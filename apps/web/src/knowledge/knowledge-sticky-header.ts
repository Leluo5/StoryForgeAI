// W18 T05 / P1-14 知识库粘性详情头状态机
// 真源：docs/01-产品与设计/知识库密度与粘性详情头交互.md §2.2 / §2.6。
//
// 展开态（scrollTop ≈ 0）↔ 压缩态（向下滚动超过阈值）：
// - 进入压缩：scrollTop > 48（或头高度一半）
// - 回到展开：scrollTop < 8
// 8–48 之间保持当前态（迟滞），避免临界位置反复切换导致头部抖动。

export type KnowledgeStickyHeaderState = 'expanded' | 'compressed';

export const STICKY_COMPRESS_ENTER = 48;
export const STICKY_COMPRESS_EXIT = 8;

/** 按滚动位置推进状态机；非法 scrollTop 视为 0（展开） */
export function nextKnowledgeStickyHeaderState(
  current: KnowledgeStickyHeaderState,
  scrollTop: number
): KnowledgeStickyHeaderState {
  const top = Number.isFinite(scrollTop) ? Math.max(0, scrollTop) : 0;
  if (current === 'expanded' && top > STICKY_COMPRESS_ENTER) return 'compressed';
  if (current === 'compressed' && top < STICKY_COMPRESS_EXIT) return 'expanded';
  return current;
}
