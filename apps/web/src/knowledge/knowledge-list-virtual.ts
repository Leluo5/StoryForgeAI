// ============================================================================
// 知识库管理页 · 固定行高窗口化（F-04 / T2.1，D-3=B 只做管理页）
// 依据：docs/03-规划与路线/知识库与智能推荐-规格闭环规划方案.md §4.3
//
// 口径：
//   - 行高按密度固定（title / compact / comfortable），容器内只渲染可视窗口 ± overscan；
//   - 选中态、`data-entry-id` 锚点与密度切换保持原有语义；
//   - localStorage 写入 `off` 可整体回退旧渲染（关闭态 DOM 与改造前一致，排障用）。
// ============================================================================

import type { KnowledgeDensity } from './knowledge-density';

/** 固定行高（含卡片间距；卡片自身高度在 CSS 里减去 8px 间距） */
export const KNOWLEDGE_CARD_ROW_HEIGHT: Record<KnowledgeDensity, number> = {
  title: 56,
  compact: 104,
  comfortable: 184
};

/** 可视区上下各多渲染的条目数 */
export const KNOWLEDGE_LIST_OVERSCAN = 8;
/** 未测量到容器高度时（jsdom / 首帧）的兜底视口 */
export const KNOWLEDGE_LIST_FALLBACK_VIEWPORT = 600;
export const KNOWLEDGE_LIST_VIRTUALIZATION_KEY = 'storyforge.knowledge-list.virtualization';

export interface KnowledgeListWindow {
  start: number;
  end: number;
  paddingTop: number;
  paddingBottom: number;
  totalHeight: number;
}

/** 计算窗口切片：滚动偏移以列表内容顶部为原点 */
export function knowledgeListWindow(
  itemCount: number,
  scrollTop: number,
  viewportHeight: number,
  rowHeight: number,
  overscan: number = KNOWLEDGE_LIST_OVERSCAN
): KnowledgeListWindow {
  if (itemCount <= 0) return { start: 0, end: 0, paddingTop: 0, paddingBottom: 0, totalHeight: 0 };
  const safeRowHeight = Math.max(1, rowHeight);
  const viewportRows = Math.ceil(Math.max(1, viewportHeight) / safeRowHeight);
  const firstVisible = Math.floor(Math.max(0, scrollTop) / safeRowHeight);
  const start = Math.max(0, Math.min(itemCount, firstVisible - overscan));
  const end = Math.max(start, Math.min(itemCount, firstVisible + viewportRows + overscan));
  return {
    start,
    end,
    paddingTop: start * safeRowHeight,
    paddingBottom: (itemCount - end) * safeRowHeight,
    totalHeight: itemCount * safeRowHeight
  };
}

/** 窗口化开关：默认开；写入 `off` 回退旧渲染（关闭态 DOM 与改造前一致） */
export function readKnowledgeListVirtualization(
  storage: Pick<Storage, 'getItem'> | undefined = typeof localStorage !== 'undefined' ? localStorage : undefined
): boolean {
  if (!storage) return true;
  try {
    return storage.getItem(KNOWLEDGE_LIST_VIRTUALIZATION_KEY) !== 'off';
  } catch {
    return true;
  }
}
