import type { PlotNodeStatus, PlotNodeStatusSource } from '@storyforge/contracts';

// W17 T06 节点落笔状态推导（剧情强化设计 §4.2）。
// 口径：不新增第二套状态机，derived_status 只看锚点；manual_status 由作者手改并优先。
//   无 active 锚点                       → unwritten（未落笔）
//   有 active 锚点且存在 invalid 锚点     → writing（正文在调整）
//   有 active 锚点且无 invalid 锚点       → written（已落笔）
//   finalized（已定稿）只能手写：定稿是作者判断，不由锚点推导

export interface NodeAnchorCounts {
  active: number;
  invalid: number;
}

export const PLOT_NODE_STATUS_VALUES: readonly PlotNodeStatus[] = [
  'unwritten',
  'writing',
  'written',
  'finalized'
];

export function deriveNodeStatus(counts: NodeAnchorCounts): PlotNodeStatus {
  if (counts.active <= 0) return 'unwritten';
  if (counts.invalid > 0) return 'writing';
  return 'written';
}

export interface EffectiveNodeStatus {
  status: PlotNodeStatus;
  source: PlotNodeStatusSource;
}

/** 生效状态：手改优先，其次锚点推导 */
export function effectiveNodeStatus(
  derived: PlotNodeStatus,
  manual: PlotNodeStatus | null
): EffectiveNodeStatus {
  if (manual) return { status: manual, source: 'manual' };
  return { status: derived, source: 'derived' };
}

/** DB varchar → 状态枚举；脏数据按未落笔处理，避免读路径抛错 */
export function toPlotNodeStatus(value: string | null | undefined): PlotNodeStatus {
  return PLOT_NODE_STATUS_VALUES.includes(value as PlotNodeStatus)
    ? (value as PlotNodeStatus)
    : 'unwritten';
}

export function toManualNodeStatus(value: string | null | undefined): PlotNodeStatus | null {
  return PLOT_NODE_STATUS_VALUES.includes(value as PlotNodeStatus)
    ? (value as PlotNodeStatus)
    : null;
}
