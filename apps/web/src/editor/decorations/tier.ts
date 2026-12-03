// 装饰降级档位（M-Ed-3 §四降级阶梯）。
// L0 全量装饰；L1 高负载降级（限 widget / 视口 ±buffer 收窄）；L2 性能降级（限帧构建）；
// L3 手动性能模式（仅正文高亮与评论面板，正文内联装饰全部隐藏）。
// T04 的优先级 FSM 会复用此类型；此处仅定义类型，不承载状态机逻辑。
export type DecorationTier = 'L0' | 'L1' | 'L2' | 'L3';

export const DECORATION_TIER_ORDER: readonly DecorationTier[] = ['L0', 'L1', 'L2', 'L3'];
