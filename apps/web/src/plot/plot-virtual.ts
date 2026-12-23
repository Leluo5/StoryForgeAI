import type { PlotNode } from '@storyforge/contracts';
import { NODE_HEIGHT, NODE_WIDTH, type PlotPoint } from './plot-layout';

// 剧情画布/列表的视口窗口化纯函数（03 规划 D-5=A，T3.3）
// 窗口化只决定「渲染哪些」，不改节点坐标与 DOM 属性，关掉窗口化（≤ 阈值）时与原整树渲染等价。

/** 启用窗口化的节点数阈值：不超过阈值时整树渲染，行为与改造前一致 */
export const PLOT_VIRTUAL_THRESHOLD = 50;
/** 视口外缓冲（逻辑坐标）：约一屏边缘，滚动/缩放时提前渲染，避免出现白边 */
export const PLOT_VIEWPORT_BUFFER = 240;
/** 画布容器尚未测量（首帧 / 无布局环境）时的兜底视口尺寸 */
export const PLOT_VIEWPORT_FALLBACK = { width: 1280, height: 800 };
/** 列表行高度，与 plot.css `.plot-list-row` 的 min-height 对齐 */
export const PLOT_LIST_ROW_HEIGHT = 40;
/** 列表窗口上下额外渲染的行数 */
export const PLOT_LIST_OVERSCAN = 8;
/** 列表容器尚未测量时的兜底视口高度 */
export const PLOT_LIST_FALLBACK_HEIGHT = 480;

export interface PlotViewportSize {
  width: number;
  height: number;
}

export interface PlotBounds {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

export interface PlotListWindow {
  start: number;
  end: number;
}

/** 节点数是否达到窗口化条件（≤ 阈值走整树渲染） */
export function shouldVirtualize(count: number): boolean {
  return count > PLOT_VIRTUAL_THRESHOLD;
}

/**
 * 把「容器像素 + 平移 + 缩放」换算成画布逻辑坐标系下的可视矩形（含缓冲）。
 * 容器为 0 尺寸时退回兜底视口，保证首帧不是空白。
 */
export function viewportBounds(
  size: PlotViewportSize,
  pan: PlotPoint,
  zoom: number,
  buffer: number = PLOT_VIEWPORT_BUFFER
): PlotBounds {
  const width = size.width > 0 ? size.width : PLOT_VIEWPORT_FALLBACK.width;
  const height = size.height > 0 ? size.height : PLOT_VIEWPORT_FALLBACK.height;
  const scale = zoom > 0 ? zoom : 1;
  return {
    minX: -pan.x / scale - buffer,
    minY: -pan.y / scale - buffer,
    maxX: (width - pan.x) / scale + buffer,
    maxY: (height - pan.y) / scale + buffer
  };
}

/** 节点矩形（位置 + 固定尺寸）是否与可视矩形相交 */
export function nodeInBounds(node: PlotNode, bounds: PlotBounds): boolean {
  return (
    node.position.x < bounds.maxX &&
    node.position.x + NODE_WIDTH > bounds.minX &&
    node.position.y < bounds.maxY &&
    node.position.y + NODE_HEIGHT > bounds.minY
  );
}

/** 连线包络盒是否与可视矩形相交；两端都在屏外但横穿视口时仍要渲染 */
export function segmentInBounds(from: PlotPoint, to: PlotPoint, bounds: PlotBounds, padding = 8): boolean {
  const minX = Math.min(from.x, to.x) - padding;
  const maxX = Math.max(from.x, to.x) + padding;
  const minY = Math.min(from.y, to.y) - padding;
  const maxY = Math.max(from.y, to.y) + padding;
  return minX < bounds.maxX && maxX > bounds.minX && minY < bounds.maxY && maxY > bounds.minY;
}

/** 只保留落在可视矩形内的节点（保持原顺序，便于与整树渲染做 DOM 对照） */
export function cullNodes(nodes: PlotNode[], bounds: PlotBounds): PlotNode[] {
  return nodes.filter((node) => nodeInBounds(node, bounds));
}

/**
 * 列表窗口：按滚动位置与容器高度算出渲染区间。
 * `forceIndex` 用于强制包含选中行（键盘 Home/End 跳到窗口外时仍能聚焦）。
 */
export function listWindow(
  total: number,
  scrollTop: number,
  height: number,
  options: { rowHeight?: number; overscan?: number; forceIndex?: number | null } = {}
): PlotListWindow {
  const rowHeight = options.rowHeight && options.rowHeight > 0 ? options.rowHeight : PLOT_LIST_ROW_HEIGHT;
  const overscan = options.overscan ?? PLOT_LIST_OVERSCAN;
  const viewHeight = height > 0 ? height : PLOT_LIST_FALLBACK_HEIGHT;
  const top = Math.max(0, scrollTop);
  const start = Math.max(0, Math.floor(top / rowHeight) - overscan);
  const end = Math.min(total, Math.ceil((top + viewHeight) / rowHeight) + overscan);
  return { start, end };
}
