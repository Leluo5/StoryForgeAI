// ───────────────────────────── 菜单定位与翻转（T04） ─────────────────────────────
// 真源：M-Ed-1 交互细则 §3.2 定位与翻转。
// 纯函数，只依赖输入矩形，不触碰 DOM。

export interface Point {
  x: number;
  y: number;
}

/** 锚点矩形（coordsAtPos 返回的视口坐标：含 top/bottom/left/right） */
export interface AnchorRect {
  top: number;
  bottom: number;
  left: number;
  right: number;
}

/** 菜单尺寸 */
export interface Size {
  width: number;
  height: number;
}

/** 视口（visualViewport） */
export interface Viewport {
  width: number;
  height: number;
}

export type MenuPlacement = 'bottom-start' | 'top-start' | 'bottom-end' | 'top-end';

export interface MenuPosition {
  top: number;
  left: number;
  placement: MenuPlacement;
}

/** 视口边距（§3.2 第 4 条：8px 边距） */
export const VIEWPORT_MARGIN = 8;

/** 尝试方向顺序（§3.2 第 3 条：bottom-start → top-start → bottom-end → top-end） */
export const PLACEMENT_ORDER: readonly MenuPlacement[] = ['bottom-start', 'top-start', 'bottom-end', 'top-end'];

/**
 * 计算候选放置位置。
 * - bottom-start：菜单左上角对齐锚点右下
 * - top-start：菜单左上角对齐锚点右上
 * - bottom-end：菜单右上角对齐锚点左下
 * - top-end：菜单右上角对齐锚点左上
 * 返回 null 表示该方向越界。
 */
function candidatePlacement(
  anchor: AnchorRect,
  size: Size,
  viewport: Viewport,
  placement: MenuPlacement
): MenuPosition | null {
  let top: number;
  let left: number;

  switch (placement) {
    case 'bottom-start':
      top = anchor.bottom;
      left = anchor.left;
      break;
    case 'top-start':
      top = anchor.top - size.height;
      left = anchor.left;
      break;
    case 'bottom-end':
      top = anchor.bottom;
      left = anchor.right - size.width;
      break;
    case 'top-end':
      top = anchor.top - size.height;
      left = anchor.right - size.width;
      break;
  }

  const fits =
    top >= VIEWPORT_MARGIN &&
    left >= VIEWPORT_MARGIN &&
    top + size.height <= viewport.height - VIEWPORT_MARGIN &&
    left + size.width <= viewport.width - VIEWPORT_MARGIN;

  return fits ? { top, left, placement } : null;
}

/** clamp 到视口内（§3.2 第 4 条），保留 8px 边距 */
function clampToViewport(position: MenuPosition, size: Size, viewport: Viewport): MenuPosition {
  const maxLeft = Math.max(VIEWPORT_MARGIN, viewport.width - size.width - VIEWPORT_MARGIN);
  const maxTop = Math.max(VIEWPORT_MARGIN, viewport.height - size.height - VIEWPORT_MARGIN);
  return {
    top: Math.min(Math.max(VIEWPORT_MARGIN, position.top), maxTop),
    left: Math.min(Math.max(VIEWPORT_MARGIN, position.left), maxLeft),
    placement: position.placement,
  };
}

/**
 * 放置菜单：默认 bottom-start，空间不足依次翻转，全部越界则 clamp（§3.2）。
 * anchor 为选区末端坐标（无选区取光标），已由调用方解析。
 */
export function placeMenu(anchor: AnchorRect, size: Size, viewport: Viewport): MenuPosition {
  for (const placement of PLACEMENT_ORDER) {
    const position = candidatePlacement(anchor, size, viewport, placement);
    if (position) return position;
  }
  // 全部方向越界：以默认方向 clamp 到视口（§3.2 第 4 条）
  const fallback = candidatePlacement(anchor, size, viewport, 'bottom-start');
  return clampToViewport(fallback ?? { top: VIEWPORT_MARGIN, left: VIEWPORT_MARGIN, placement: 'bottom-start' }, size, viewport);
}

/**
 * 子菜单放置：默认向右展开；右侧剩余宽度 < 子菜单宽 + 8px 时向左展开，并与父项顶端对齐（§3.2 第 6 条）。
 * parentRect 为父菜单项矩形。
 */
export function placeSubmenu(parentRect: AnchorRect, size: Size, viewport: Viewport): MenuPosition {
  const rightGap = viewport.width - parentRect.right;
  if (rightGap >= size.width + VIEWPORT_MARGIN) {
    // 向右展开，顶端与父项对齐
    return { top: parentRect.top, left: parentRect.right, placement: 'bottom-start' };
  }
  // 向左展开，顶端与父项对齐
  return { top: parentRect.top, left: parentRect.left - size.width, placement: 'top-start' };
}
