// ───────────────────────────── 实体子菜单「搜索优先」面板窗口化（P1-13） ─────────────────────────────
// 真源：编辑器-卷ED4-M-Ed-3与4 §五（角色子菜单虚拟列表）。
// 口径：
//   - 命中数 ≤ ENTITY_SEARCH_VIRTUAL_THRESHOLD 时保持改造前口径（全量渲染，DOM 与行为逐字节不变）；
//   - 超过阈值才窗口化：固定行高 36px、可视区 ± overscan 5，窗口始终扩到包含 activeIndex
//     （aria-activedescendant 指向的节点必须在 DOM 里）；
//   - 未测量到容器高度时（jsdom / 首帧）按 CSS 上限 360px 兜底（.editor-entity-search-list
//     max-height: min(50vh, 360px)）。

/** 虚拟化模式的固定行高（ED4 §五：32～36px） */
export const ENTITY_SEARCH_ROW_HEIGHT = 36;
/** 可视区上下各多渲染的条目数 */
export const ENTITY_SEARCH_OVERSCAN = 5;
/** 命中数超过该阈值才窗口化；以内全量渲染（小菜单不改行为） */
export const ENTITY_SEARCH_VIRTUAL_THRESHOLD = 60;
/** 容器高度兜底（CSS max-height 上限） */
export const ENTITY_SEARCH_VIEWPORT_FALLBACK = 360;

export interface EntitySearchWindowState {
  /** 渲染切片 [start, end) */
  start: number;
  end: number;
  /** 切片上方 / 下方的占位高度（px） */
  paddingTop: number;
  paddingBottom: number;
  /** 列表内容总高（px） */
  totalHeight: number;
  /** 是否处于窗口化渲染 */
  virtualized: boolean;
}

/**
 * 计算命中列表的渲染窗口。纯函数：同输入同输出。
 * 窗口始终扩到包含 activeIndex（读屏与键盘高亮依赖该节点真实存在）。
 */
export function entitySearchWindow(
  itemCount: number,
  scrollTop: number,
  viewportHeight: number,
  activeIndex: number,
  rowHeight: number = ENTITY_SEARCH_ROW_HEIGHT,
  overscan: number = ENTITY_SEARCH_OVERSCAN,
  threshold: number = ENTITY_SEARCH_VIRTUAL_THRESHOLD
): EntitySearchWindowState {
  const total = Math.max(0, itemCount);
  if (total <= threshold) {
    return {
      start: 0,
      end: total,
      paddingTop: 0,
      paddingBottom: 0,
      totalHeight: total * rowHeight,
      virtualized: false
    };
  }

  const safeRowHeight = Math.max(1, rowHeight);
  const viewport = Math.max(1, viewportHeight || ENTITY_SEARCH_VIEWPORT_FALLBACK);
  const viewportRows = Math.ceil(viewport / safeRowHeight);
  const overscanRows = Math.max(0, overscan);

  // 高亮项远离滚动视口（End / 输入复位等键盘领先于滚动的情形）→ 以高亮为锚重开窗口；
  // 否则按滚动位置切窗。两种情形都保证 activeIndex 落在 [start, end) 内。
  const active = Math.max(0, Math.min(total - 1, activeIndex));
  const firstVisible = Math.floor(Math.max(0, scrollTop) / safeRowHeight);
  const activeVisible = active >= firstVisible - overscanRows && active <= firstVisible + viewportRows + overscanRows;
  const anchor = activeVisible ? firstVisible : active;

  const start = Math.max(0, Math.min(total, anchor - overscanRows));
  const end = Math.max(start, Math.min(total, anchor + viewportRows + overscanRows));

  return {
    start,
    end,
    paddingTop: start * safeRowHeight,
    paddingBottom: (total - end) * safeRowHeight,
    totalHeight: total * safeRowHeight,
    virtualized: true
  };
}

/**
 * 把第 index 行滚进可视区所需的容器 scrollTop：
 * 行在视口上方 → 滚到行顶；行在视口下方 → 滚到「行底 − 视口高」；已在视口内 → 保持不变。
 */
export function entitySearchScrollTopFor(
  index: number,
  currentScrollTop: number,
  viewportHeight: number,
  totalHeight: number,
  rowHeight: number = ENTITY_SEARCH_ROW_HEIGHT
): number {
  const viewport = Math.max(1, viewportHeight || ENTITY_SEARCH_VIEWPORT_FALLBACK);
  const safeRowHeight = Math.max(1, rowHeight);
  const rowTop = Math.max(0, index) * safeRowHeight;
  const rowBottom = rowTop + safeRowHeight;
  const current = Math.max(0, currentScrollTop);
  if (rowTop < current) return rowTop;
  if (rowBottom > current + viewport) return Math.max(0, Math.min(rowBottom - viewport, Math.max(0, totalHeight - viewport)));
  return current;
}
