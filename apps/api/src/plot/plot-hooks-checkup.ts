import type { ChapterHookCheckupIssue, ChapterHookCheckupSummary } from '@storyforge/contracts';

// M3c-6 T02 章末钩子体检（设计 §5.2 纯函数核心，规则阈值集中在此便于调整）。
// 只读计算，不修改数据、不进任务队列（§5.2 末段）。
// 章序口径：卷序 → 章序，unknown 章节不参与连续判断（§5.3）。

/** HK-01 连续强钩（strength 3）章数 */
export const HK01_STRONG_RUN = 3;
/** HK-02 连续无钩（无 planted / paid）章数 */
export const HK02_SILENT_RUN = 5;
/** HK-03 已埋超过该章数仍未回收且无回收计划 */
export const HK03_UNPAID_GAP = 10;
/** 一章最多槽位数（HK-06 与库层 UNIQUE 一致） */
export const HK_MAX_SLOTS = 3;

export interface HookCheckupHook {
  id: string;
  chapter_id: string;
  slot: number;
  strength: number;
  status: string;
  payoff_chapter_id: string | null;
}

export interface ChapterHookCheckupInput {
  /** chapterId → 章序；缺项即 unknown，不参与 HK-01 / HK-02 / HK-03 */
  order: Map<string, number>;
  /** 参与节奏计算的章（unknown 已在调用方剔除） */
  chapters: string[];
  hooks: HookCheckupHook[];
}

// 只有已埋设与已回收的钩子参与节奏判断；planned / dropped 不参与 HK-01 / HK-02（§5.2）
function isLive(status: string): boolean {
  return status === 'planted' || status === 'paid';
}

/** HK-01：连续 3 章强度 3（只计 planted / paid） */
function strongHookFatigue(order: Map<string, number>, chapters: string[], hooks: HookCheckupHook[]): ChapterHookCheckupIssue[] {
  const strong = new Set<string>();
  for (const hook of hooks) {
    if (isLive(hook.status) && hook.strength === 3) strong.add(hook.chapter_id);
  }
  return reportRun(order, chapters, strong, 'HK-01', HK01_STRONG_RUN, '强钩疲劳，建议插入日常章或弱钩');
}

/** HK-02：连续 5 章无 planted / paid 钩子 */
function silentRun(order: Map<string, number>, chapters: string[], hooks: HookCheckupHook[]): ChapterHookCheckupIssue[] {
  const hasLive = new Set<string>();
  for (const hook of hooks) if (isLive(hook.status)) hasLive.add(hook.chapter_id);
  // 取反：无已埋设/已回收钩子的章
  const silent = new Set(chapters.filter((id) => !hasLive.has(id)));
  return reportRun(order, chapters, silent, 'HK-02', HK02_SILENT_RUN, '留存风险，建议补钩');
}

/**
 * 通用连续段上报：chapters 按章序升序，命中 condition 的连续段长度 ≥ threshold 时报一条。
 * 只报满阈值的段，避免结尾不足阈值的段误报（设计 §5.2）。
 */
function reportRun(
  order: Map<string, number>,
  chapters: string[],
  condition: Set<string>,
  code: string,
  threshold: number,
  reason: string
): ChapterHookCheckupIssue[] {
  const issues: ChapterHookCheckupIssue[] = [];
  let start = -1;
  for (let i = 0; i <= chapters.length; i += 1) {
    const chapterId = i < chapters.length ? chapters[i] : undefined;
    const hit = chapterId !== undefined && condition.has(chapterId);
    if (hit) {
      if (start === -1) start = i;
      continue;
    }
    if (start !== -1 && i - start >= threshold) {
      const startChapter = chapters[start];
      const endChapter = chapters[i - 1];
      if (startChapter === undefined || endChapter === undefined) continue;
      issues.push({
        code,
        severity: 'warning',
        chapter_id: endChapter,
        hook_id: null,
        message: `连续 ${i - start} 章${reason}（第 ${(order.get(startChapter) ?? 0) + 1}–${(order.get(endChapter) ?? 0) + 1} 章）`
      });
    }
    start = -1;
  }
  return issues;
}

/** HK-03：已埋超过 10 章仍未回收且无回收计划 */
function longUnpaid(order: Map<string, number>, hooks: HookCheckupHook[]): ChapterHookCheckupIssue[] {
  let lastOrder: number | null = null;
  for (const [, orderValue] of order) lastOrder = Math.max(lastOrder ?? -1, orderValue);
  const reference = lastOrder ?? 0;
  const issues: ChapterHookCheckupIssue[] = [];
  for (const hook of hooks) {
    if (hook.status !== 'planted') continue;
    if (hook.payoff_chapter_id) continue;
    const plantOrder = order.get(hook.chapter_id);
    if (plantOrder === undefined) continue;
    if (reference - plantOrder > HK03_UNPAID_GAP) {
      issues.push({
        code: 'HK-03',
        severity: 'warning',
        chapter_id: hook.chapter_id,
        hook_id: hook.id,
        message: `已埋设 ${reference - plantOrder} 章仍未回收且无回收计划，长期未回收`
      });
    }
  }
  return issues;
}

/** HK-04：填了回收章节但状态不是 paid */
function pendingPayoff(hooks: HookCheckupHook[]): ChapterHookCheckupIssue[] {
  const issues: ChapterHookCheckupIssue[] = [];
  for (const hook of hooks) {
    if (hook.payoff_chapter_id && hook.status !== 'paid') {
      issues.push({
        code: 'HK-04',
        severity: 'info',
        chapter_id: hook.chapter_id,
        hook_id: hook.id,
        message: `已填写回收章节但状态为 ${hook.status}，回收待确认`
      });
    }
  }
  return issues;
}

/** HK-05：回收章节位置早于埋设章节 */
function payoffBeforePlant(order: Map<string, number>, hooks: HookCheckupHook[]): ChapterHookCheckupIssue[] {
  const issues: ChapterHookCheckupIssue[] = [];
  for (const hook of hooks) {
    if (!hook.payoff_chapter_id) continue;
    const plant = order.get(hook.chapter_id);
    const payoff = order.get(hook.payoff_chapter_id);
    if (plant === undefined || payoff === undefined) continue;
    if (payoff < plant) {
      issues.push({
        code: 'HK-05',
        severity: 'error',
        chapter_id: hook.chapter_id,
        hook_id: hook.id,
        message: `回收章节（第 ${payoff + 1} 章）早于埋设章节（第 ${plant + 1} 章），回收早于埋设`
      });
    }
  }
  return issues;
}

/** HK-06：同一章槽位超过 3 个（库层 UNIQUE 兜底，此处只做数据体检） */
function slotOverflow(hooks: HookCheckupHook[]): ChapterHookCheckupIssue[] {
  const perChapter = new Map<string, number>();
  for (const hook of hooks) perChapter.set(hook.chapter_id, (perChapter.get(hook.chapter_id) ?? 0) + 1);
  const issues: ChapterHookCheckupIssue[] = [];
  for (const [chapterId, count] of perChapter) {
    if (count > HK_MAX_SLOTS) {
      issues.push({
        code: 'HK-06',
        severity: 'error',
        chapter_id: chapterId,
        hook_id: null,
        message: `同一章 ${count} 个钩子，超过上限 ${HK_MAX_SLOTS}（数据库约束不应出现，请核查数据）`
      });
    }
  }
  return issues;
}

export function buildChapterHookCheckupSummary(
  issues: ChapterHookCheckupIssue[]
): ChapterHookCheckupSummary {
  let errors = 0;
  let warnings = 0;
  let infos = 0;
  for (const issue of issues) {
    if (issue.severity === 'error') errors += 1;
    else if (issue.severity === 'warning') warnings += 1;
    else infos += 1;
  }
  return { total: issues.length, errors, warnings, infos };
}

/**
 * 跑全部体检规则。chapters 传入时只算 HK-01 / HK-02（节奏规则），其余规则不受章序影响。
 * 返回问题按章序升序（unknown 章排末尾），便于前端稳定渲染。
 */
export function runChapterHookCheckup(input: ChapterHookCheckupInput): ChapterHookCheckupIssue[] {
  const { order, hooks } = input;
  const chapters = input.chapters.filter((id) => order.has(id));
  const ranked = [...chapters].sort((a, b) => (order.get(a) ?? 0) - (order.get(b) ?? 0));
  const issues = [
    ...strongHookFatigue(order, ranked, hooks),
    ...silentRun(order, ranked, hooks),
    ...longUnpaid(order, hooks),
    ...pendingPayoff(hooks),
    ...payoffBeforePlant(order, hooks),
    ...slotOverflow(hooks)
  ];
  return issues.sort((a, b) => {
    const oa = a.chapter_id ? (order.get(a.chapter_id) ?? Number.MAX_SAFE_INTEGER) : Number.MAX_SAFE_INTEGER;
    const ob = b.chapter_id ? (order.get(b.chapter_id) ?? Number.MAX_SAFE_INTEGER) : Number.MAX_SAFE_INTEGER;
    return oa - ob || a.code.localeCompare(b.code) || (a.hook_id ?? '').localeCompare(b.hook_id ?? '');
  });
}
