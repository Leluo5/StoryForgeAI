// W19 T07 · 写作节奏反馈（工作台强化设计 §六）
// 只做本地计算：本次会话字数、专注时长、修订密度、章节目标进度；
// 不采集正文内容、不上传原始输入、不进右栏（只在底栏与目标弹层展示）。

export interface RhythmInput {
  /** 进入会话时的章节字数基线 */
  baselineWords: number;
  /** 当前章节字数（与编辑器字数同源） */
  currentWords: number;
  /** 本次会话已聚焦时长（毫秒） */
  focusMs: number;
  /** 当前章节待处理修订数（来自导航聚合；缺省按 0） */
  pendingRevisions: number;
  /** 章节目标字数；0 表示未设目标 */
  wordTarget: number;
}

export interface RhythmSnapshot {
  sessionWords: number;
  focusMs: number;
  /** 每 1000 字的待处理修订数，保留 1 位小数 */
  revisionDensity: number;
  /** 目标进度 0–1；未设目标为 null */
  targetProgress: number | null;
  /** 当前字数是否已达目标 */
  targetReached: boolean;
}

export function computeRhythm(input: RhythmInput): RhythmSnapshot {
  const current = Math.max(0, Math.round(input.currentWords));
  const baseline = Math.max(0, Math.round(input.baselineWords));
  const sessionWords = Math.max(0, current - baseline);
  const targetProgress = input.wordTarget > 0 ? Math.min(1, current / input.wordTarget) : null;
  return {
    sessionWords,
    focusMs: Math.max(0, Math.round(input.focusMs)),
    revisionDensity: current > 0 ? Math.round((Math.max(0, input.pendingRevisions) * 1000 / current) * 10) / 10 : 0,
    targetProgress,
    targetReached: targetProgress !== null && targetProgress >= 1
  };
}

/** 时长文案：<1 分 / N 分 / N 时 M 分；用于底栏，不显示秒 */
export function formatFocusDuration(focusMs: number): string {
  const minutes = Math.floor(Math.max(0, focusMs) / 60_000);
  if (minutes < 1) return '不足 1 分';
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return hours > 0 ? `${hours} 时 ${rest} 分` : `${rest} 分`;
}

/** 目标进度文案：未设目标返回「未设目标」，否则百分比 */
export function formatTargetProgress(snapshot: RhythmSnapshot): string {
  if (snapshot.targetProgress === null) return '未设目标';
  return `${Math.round(snapshot.targetProgress * 100)}%`;
}
