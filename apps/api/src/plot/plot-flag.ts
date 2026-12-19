import { env } from '../config/env';

// M3c-6 五开关的按作者灰度闸门（信息差 / 因果 / 弧光 / 节拍落树 / 读者反馈）。
// 判定顺序：全局开关开 → 全部作者可用；否则仅 PLOT_GRAY_AUTHOR_IDS 命中的作者可用。
// 关闭态语义不变：控制器仍抛 404 + <FLAG>_DISABLED，旧路径不受影响。
// 名单为空（默认）即回到「全局关闭」基线；名单只由部署环境注入，不在仓库写死作者。

export const PLOT_GRAY_FLAGS = [
  'PLOT_INFO_GAP',
  'PLOT_CAUSAL',
  'CHARACTER_ARC',
  'PLOT_TEMPLATE_APPLY',
  'PLOT_READER_FEEDBACK'
] as const;

export type PlotGrayFlag = (typeof PLOT_GRAY_FLAGS)[number];

export function isPlotFeatureEnabled(flag: PlotGrayFlag, authorId?: string | null): boolean {
  if (env[flag]) return true;
  if (!authorId) return false;
  return env.PLOT_GRAY_AUTHOR_IDS.includes(authorId);
}
