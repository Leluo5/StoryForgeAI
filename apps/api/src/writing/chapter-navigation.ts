import type {
  ChapterNavigationItem,
  ChapterPending,
  ChapterStage,
  VolumeNavigationItem,
  WorkNavigationResponse
} from '@storyforge/contracts';

// ============================================================================
// W21 T01 · 导航聚合纯函数
// 依据：docs/01-产品与设计/章节导航强化设计.md §二
// 服务层只负责 5 条批量查询（卷 / 章 / 修订 / 待办 / 评论），组装与汇总在这里，
// 便于用 1,000 章数据做无 IO 的性能门禁（P95 < 300ms 的组装部分）。
// ============================================================================

export interface NavigationChapterRow {
  id: string;
  volume_id: string;
  title: string;
  position: number;
  stage: ChapterStage;
  word_count: number;
  word_target: number;
  pending: ChapterPending;
  last_edited_at: Date | string | null;
}

export interface NavigationVolumeRow {
  id: string;
  title: string;
  position: number;
}

function toIso(value: Date | string | null): string | null {
  if (value === null) return null;
  return value instanceof Date ? value.toISOString() : value;
}

/** 按卷汇总章节与目标；卷内章节保持服务层给定的 position 顺序 */
export function buildWorkNavigation(
  workId: string,
  volumes: NavigationVolumeRow[],
  chapters: NavigationChapterRow[]
): WorkNavigationResponse {
  const byVolume = new Map<string, NavigationChapterRow[]>();
  for (const chapter of chapters) {
    const list = byVolume.get(chapter.volume_id);
    if (list) list.push(chapter);
    else byVolume.set(chapter.volume_id, [chapter]);
  }

  const items: VolumeNavigationItem[] = volumes.map((volume) => {
    const list = (byVolume.get(volume.id) ?? [])
      .slice()
      .sort((left, right) => left.position - right.position);
    const chaptersInVolume: ChapterNavigationItem[] = list.map((chapter) => ({
      id: chapter.id,
      volume_id: chapter.volume_id,
      title: chapter.title,
      position: chapter.position,
      stage: chapter.stage,
      word_count: chapter.word_count,
      word_target: chapter.word_target,
      pending: chapter.pending,
      last_edited_at: toIso(chapter.last_edited_at)
    }));
    return {
      id: volume.id,
      title: volume.title,
      position: volume.position,
      chapter_count: chaptersInVolume.length,
      word_count: chaptersInVolume.reduce((total, chapter) => total + chapter.word_count, 0),
      word_target: chaptersInVolume.reduce((total, chapter) => total + chapter.word_target, 0),
      chapters: chaptersInVolume
    };
  });

  return {
    work_id: workId,
    volumes: items,
    totals: {
      chapter_count: chapters.length,
      word_count: items.reduce((total, volume) => total + volume.word_count, 0),
      word_target: items.reduce((total, volume) => total + volume.word_target, 0)
    }
  };
}

/** 待处理徽标优先级：修订 > 待办/评论 > 字数 > 阶段（设计 §2.1），供前端复用同一口径 */
export function pendingBadgeCount(pending: ChapterPending): number {
  return pending.revisions + pending.todos + pending.comments;
}
