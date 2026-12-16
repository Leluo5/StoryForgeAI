// M3c-6 T22 读者反馈汇总与洞察（读者反馈闭环设计 §6.1–§6.3）
// 纯函数：区间展开、同章同信号最新覆盖、情绪样本量加权、R-01–R-03 洞察。
// 不触库：章节/关联读取、过滤与权限由 ReaderFeedbackService 负责。

import type {
  ReaderChapterSummary,
  ReaderFeedbackInsights,
  ReaderSignalKind
} from '@storyforge/contracts';

export interface ReaderChapterRef {
  id: string;
  title: string;
  volume_title: string;
  /** 章节是否有正文（R-03 只统计有正文的章节） */
  has_content: boolean;
}

export interface ReaderLinkRef {
  id: string;
  entry_id: string;
  start_chapter_id: string;
  end_chapter_id: string | null;
  truncated: boolean;
  signal_kind: ReaderSignalKind;
  metric_value: number | null;
  sample_size: number | null;
  updated_at: string;
}

export interface ReaderSummaryScope {
  from_chapter_id?: string | undefined;
  to_chapter_id?: string | undefined;
  signal_kind?: ReaderSignalKind | undefined;
}

export interface ReaderSummaryResult {
  chapters: ReaderChapterSummary[];
  insights: ReaderFeedbackInsights;
}

function latestWins(current: ReaderLinkRef | null, candidate: ReaderLinkRef): ReaderLinkRef {
  if (!current) return candidate;
  const currentTime = Date.parse(current.updated_at);
  const candidateTime = Date.parse(candidate.updated_at);
  if (candidateTime !== currentTime) return candidateTime > currentTime ? candidate : current;
  return candidate.id > current.id ? candidate : current;
}

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

/** 展开单条关联覆盖的章序下标；区间不合法或端点缺失返回空 */
function expandLink(link: ReaderLinkRef, orderIndex: Map<string, number>): number[] {
  const start = orderIndex.get(link.start_chapter_id);
  if (start === undefined) return [];
  if (link.end_chapter_id === null) return [start];
  const end = orderIndex.get(link.end_chapter_id);
  if (end === undefined || end < start) return [];
  const indexes: number[] = [];
  for (let index = start; index <= end; index += 1) indexes.push(index);
  return indexes;
}

/**
 * 汇总入口：chapters 必须已按卷序 → 章序排列（§6.4）。
 * 区间筛选按 from/to 的章序闭区间裁剪输出；关联仍按完整章序展开后再裁剪。
 */
export function summarizeReaderFeedback(
  chapters: ReaderChapterRef[],
  links: ReaderLinkRef[],
  scope: ReaderSummaryScope = {}
): ReaderSummaryResult {
  const orderIndex = new Map(chapters.map((chapter, index) => [chapter.id, index]));
  const from = scope.from_chapter_id ? orderIndex.get(scope.from_chapter_id) : undefined;
  const to = scope.to_chapter_id ? orderIndex.get(scope.to_chapter_id) : undefined;
  const scopeStart = from ?? 0;
  const scopeEnd = to ?? chapters.length - 1;

  const activeLinks = links.filter(
    (link) => !link.truncated && (scope.signal_kind === undefined || link.signal_kind === scope.signal_kind)
  );

  const byChapter = new Map<
    number,
    { count: number; entryIds: Set<string>; drop: ReaderLinkRef | null; retention: ReaderLinkRef | null; abandon: ReaderLinkRef | null; sentiment: Array<{ value: number; weight: number }> }
  >();
  for (const link of activeLinks) {
    for (const index of expandLink(link, orderIndex)) {
      if (index < scopeStart || index > scopeEnd) continue;
      const bucket = byChapter.get(index) ?? {
        count: 0,
        entryIds: new Set<string>(),
        drop: null,
        retention: null,
        abandon: null,
        sentiment: []
      };
      bucket.count += 1;
      bucket.entryIds.add(link.entry_id);
      if (link.signal_kind === 'drop_rate') bucket.drop = latestWins(bucket.drop, link);
      else if (link.signal_kind === 'retention') bucket.retention = latestWins(bucket.retention, link);
      else if (link.signal_kind === 'abandon_rate') bucket.abandon = latestWins(bucket.abandon, link);
      else if (link.signal_kind === 'sentiment' && link.metric_value !== null) {
        bucket.sentiment.push({ value: link.metric_value, weight: link.sample_size ?? 1 });
      }
      byChapter.set(index, bucket);
    }
  }

  const summaries: ReaderChapterSummary[] = [];
  for (let index = scopeStart; index <= scopeEnd && index < chapters.length; index += 1) {
    const chapter = chapters[index];
    if (!chapter) continue;
    const bucket = byChapter.get(index);
    let sentiment: number | null = null;
    if (bucket && bucket.sentiment.length > 0) {
      const totalWeight = bucket.sentiment.reduce((sum, item) => sum + item.weight, 0);
      const weighted = bucket.sentiment.reduce((sum, item) => sum + item.value * item.weight, 0);
      sentiment = totalWeight > 0 ? round1(weighted / totalWeight) : null;
    }
    summaries.push({
      chapter_id: chapter.id,
      title: chapter.title,
      volume_title: chapter.volume_title,
      order: index,
      drop_rate: bucket?.drop?.metric_value ?? null,
      retention: bucket?.retention?.metric_value ?? null,
      abandon_rate: bucket?.abandon?.metric_value ?? null,
      sentiment,
      feedback_count: bucket?.count ?? 0,
      entry_ids: bucket ? [...bucket.entryIds] : []
    });
  }

  // R-01 下滑最大章节：并列取靠前章节
  let topDrop: { chapter_id: string; value: number } | null = null;
  for (const summary of summaries) {
    if (summary.drop_rate === null) continue;
    if (!topDrop || summary.drop_rate > topDrop.value) {
      topDrop = { chapter_id: summary.chapter_id, value: summary.drop_rate };
    }
  }

  // R-02 连续 3 章及以上 sentiment < -30；无数据视为中断
  const negativeRuns: ReaderFeedbackInsights['negative_runs'] = [];
  let runStart = -1;
  for (let index = 0; index <= summaries.length; index += 1) {
    const summary = summaries[index];
    const negative = summary !== undefined && summary.sentiment !== null && summary.sentiment < -30;
    if (negative && runStart === -1) runStart = index;
    if (!negative && runStart !== -1) {
      const length = index - runStart;
      if (length >= 3) {
        negativeRuns.push({
          start_chapter_id: summaries[runStart]!.chapter_id,
          end_chapter_id: summaries[index - 1]!.chapter_id,
          length
        });
      }
      runStart = -1;
    }
  }

  // R-03 有正文但没有关联的章节
  const missingChapters = summaries
    .filter((summary) => summary.feedback_count === 0)
    .filter((summary) => chapters[summary.order]?.has_content)
    .map((summary) => summary.chapter_id);

  return { chapters: summaries, insights: { top_drop_chapter: topDrop, negative_runs: negativeRuns, missing_chapters: missingChapters } };
}
