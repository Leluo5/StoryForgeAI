import type { CommandId, DurationTier } from '../types';

// ───────────────────────────── 可发现性与信任（M3c-14 T06） ─────────────────────────────
// 真源：M3c-14 02-技术方案 §七 + 设计 §五。
// 口径：
// - 首次提示「右键或划词可调用 AI」只出现一次，可关闭，关闭即写本机标记（SEL-09）；
// - 耗时档位：短 <5s、中 5–20s、长 >20s；有历史按 P50 标定，无历史按命令默认档（O4）；
// - 全部状态只存本机 localStorage，不上传、不写库。

/** 首次提示标记键（02 §七） */
export const SELECTION_HINT_KEY = 'selection.hintSeen';

/** 首次提示文案（设计 §五.1） */
export const SELECTION_HINT_TEXT = '右键或划词可调用 AI';

/** 档位阈值（O4：短 <5s、中 5–20s、长 >20s） */
export const DURATION_TIER_THRESHOLDS = { shortMs: 5000, mediumMs: 20_000 } as const;

/** 档位展示文案（菜单内弱化展示） */
export const DURATION_TIER_LABELS: Record<DurationTier, string> = {
  short: '约 5 秒内',
  medium: '约 5–20 秒',
  long: '约 20 秒以上',
};

/** 最小存储接口（便于单测注入） */
export interface HintStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

function resolveStorage(storage?: HintStorage): HintStorage | undefined {
  return storage ?? (typeof localStorage !== 'undefined' ? localStorage : undefined);
}

/** 是否还需要展示首次提示（未见标记才展示，SEL-09） */
export function shouldShowSelectionHint(storage?: HintStorage): boolean {
  const store = resolveStorage(storage);
  if (!store) return false;
  try {
    return store.getItem(SELECTION_HINT_KEY) !== '1';
  } catch {
    return false;
  }
}

/** 写入「已展示」标记：关闭提示后不再出现 */
export function markSelectionHintSeen(storage?: HintStorage): void {
  const store = resolveStorage(storage);
  if (!store) return;
  try {
    store.setItem(SELECTION_HINT_KEY, '1');
  } catch {
    // 存储不可用时仅本会话不重复提示，不阻塞菜单打开
  }
}

/** 按耗时（ms）判定档位；边界 5,000 / 20,000 归入较长一档 */
export function durationTierForMs(durationMs: number): DurationTier {
  if (durationMs < DURATION_TIER_THRESHOLDS.shortMs) return 'short';
  if (durationMs <= DURATION_TIER_THRESHOLDS.mediumMs) return 'medium';
  return 'long';
}

/** 档位文案（未开启可发现性时菜单不渲染） */
export function formatDurationHint(tier: DurationTier): string {
  return DURATION_TIER_LABELS[tier];
}

/**
 * 命令默认档位（无历史时按命令默认档，02 §七）。
 * 只覆盖 AI 类动作：写类命令本地执行、无需标注。
 */
export const DEFAULT_COMMAND_DURATION: Partial<Record<CommandId, DurationTier>> = {
  'ai.continue': 'long',
  'ai.polish': 'medium',
  'ai.expand': 'long',
  'ai.condense': 'medium',
  'ai.rewrite': 'long',
  'selection.tone': 'medium',
  'selection.subtext': 'long',
  'selection.senses': 'long',
  'selection.tighten': 'medium',
};

/** 历史耗时中位数（P50）；空历史返回 null */
export function medianDuration(history: readonly number[]): number | null {
  const usable = history.filter((value) => Number.isFinite(value) && value >= 0);
  if (usable.length === 0) return null;
  const sorted = [...usable].sort((left, right) => left - right);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0
    ? ((sorted[middle - 1] ?? 0) + (sorted[middle] ?? 0)) / 2
    : (sorted[middle] ?? 0);
}

/** 解析命令耗时档位：有历史按 P50，无历史按默认档（无默认档返回 undefined） */
export function resolveDurationTier(
  commandId: CommandId,
  history?: readonly number[]
): DurationTier | undefined {
  const median = history && history.length > 0 ? medianDuration(history) : null;
  if (median !== null) return durationTierForMs(median);
  return DEFAULT_COMMAND_DURATION[commandId];
}
