import { useEffect, useRef, useState, type JSX, type KeyboardEvent, type MouseEvent as ReactMouseEvent } from 'react';
import type { PlotNode } from '@storyforge/contracts';
import { buildTreeRows, ORIGIN_LABEL } from './plot-state';
import { listWindow, PLOT_LIST_FALLBACK_HEIGHT, PLOT_LIST_ROW_HEIGHT, shouldVirtualize } from './plot-virtual';

interface Props {
  nodes: PlotNode[];
  selectedNodeId: string | null;
  onSelect: (nodeId: string) => void;
  onDelete: (nodeId: string) => void;
  /** 因专属归属者归档而隐藏的节点 id：其子节点退化为顶层并带文字提示（M3c-2 T40） */
  archivedNodeIds?: string[];
  /** W22 粒度扩展：节点右键菜单（列表与画布同一入口） */
  onNodeContextMenu?: ((nodeId: string, event: ReactMouseEvent<HTMLDivElement>) => void) | undefined;
}

/** 列表视图：画布的等价键盘操作路径（02-技术方案 §6.4）；节点多时按滚动窗口渲染（T3.3） */
export function PlotNodeList(props: Props): JSX.Element {
  const rows = buildTreeRows(props.nodes);
  const itemRefs = useRef(new Map<string, HTMLDivElement>());
  const containerRef = useRef<HTMLDivElement>(null);
  const [scrollTop, setScrollTop] = useState(0);
  const [viewportHeight, setViewportHeight] = useState(0);
  // 节点数 ≤ 阈值时整树渲染，DOM 与改造前一致；超过后只渲染滚动窗口 ± 缓冲
  const virtualized = shouldVirtualize(rows.length);
  const isEmpty = rows.length === 0;

  useEffect(() => {
    const element = containerRef.current;
    if (!element) return;
    const measure = () => {
      setViewportHeight((current) => (current === element.clientHeight ? current : element.clientHeight));
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [isEmpty]);

  const { start, end } = virtualized
    ? listWindow(rows.length, scrollTop, viewportHeight)
    : { start: 0, end: rows.length };
  const selectedIndex = props.selectedNodeId
    ? rows.findIndex((row) => row.node.id === props.selectedNodeId)
    : -1;
  // 选中行被滚出窗口时仍保留一个可 Tab 进入的行，避免键盘入口消失
  const tabbableIndex =
    selectedIndex >= start && selectedIndex < end ? selectedIndex : start;

  // 选中行落在窗口外时（Home/End、外部定位）先把滚动位置挪过去，窗口随之包含该行
  useEffect(() => {
    if (!virtualized || selectedIndex < 0) return;
    const element = containerRef.current;
    if (!element) return;
    const viewHeight = viewportHeight > 0 ? viewportHeight : PLOT_LIST_FALLBACK_HEIGHT;
    const top = selectedIndex * PLOT_LIST_ROW_HEIGHT;
    const target =
      top < element.scrollTop
        ? top
        : top + PLOT_LIST_ROW_HEIGHT > element.scrollTop + viewHeight
          ? top + PLOT_LIST_ROW_HEIGHT - viewHeight
          : element.scrollTop;
    if (target !== element.scrollTop) {
      element.scrollTop = target;
      setScrollTop(target);
    }
  }, [virtualized, selectedIndex, viewportHeight]);

  // 窗口移动后重新聚焦选中行（虚拟化后目标行可能是刚渲染出来的）
  useEffect(() => {
    if (!props.selectedNodeId) return;
    const element = itemRefs.current.get(props.selectedNodeId);
    if (!element) return;
    element.focus();
    element.scrollIntoView?.({ block: 'nearest' });
  }, [props.selectedNodeId, start, end]);

  function moveSelection(index: number, delta: number) {
    const next = rows[index + delta];
    if (next) props.onSelect(next.node.id);
  }

  function handleKeyDown(event: KeyboardEvent<HTMLDivElement>, index: number, node: PlotNode) {
    switch (event.key) {
      case 'ArrowDown':
        event.preventDefault();
        moveSelection(index, 1);
        break;
      case 'ArrowUp':
        event.preventDefault();
        moveSelection(index, -1);
        break;
      case 'Home':
        event.preventDefault();
        if (rows[0]) props.onSelect(rows[0].node.id);
        break;
      case 'End':
        event.preventDefault();
        if (rows.at(-1)) props.onSelect(rows.at(-1)!.node.id);
        break;
      case 'Delete':
      case 'Backspace':
        event.preventDefault();
        props.onDelete(node.id);
        break;
      default:
        break;
    }
  }

  if (rows.length === 0) {
    return <p className="plot-list-empty" role="status">没有匹配的节点，试试放宽搜索或筛选条件。</p>;
  }

  return (
    <div
      ref={containerRef}
      className="plot-node-list"
      role="tree"
      aria-label="剧情节点列表"
      onScroll={virtualized ? (event) => setScrollTop(event.currentTarget.scrollTop) : undefined}
    >
      {virtualized && start > 0 ? (
        <div role="none" aria-hidden="true" style={{ height: start * PLOT_LIST_ROW_HEIGHT }} />
      ) : null}
      {rows.slice(start, end).map(({ node, depth }, offset) => {
        const index = start + offset;
        const selected = node.id === props.selectedNodeId;
        const archivedParent = node.parent_id !== null && (props.archivedNodeIds ?? []).includes(node.parent_id);
        return (
          <div
            key={node.id}
            role="treeitem"
            aria-level={depth + 1}
            aria-selected={selected}
            tabIndex={index === tabbableIndex ? 0 : -1}
            data-node-id={node.id}
            data-archived-parent={archivedParent ? 'true' : undefined}
            ref={(element) => {
              if (element) itemRefs.current.set(node.id, element);
              else itemRefs.current.delete(node.id);
            }}
            className={`plot-list-row${selected ? ' is-selected' : ''}${virtualized ? ' is-virtualized' : ''}`}
            style={{ paddingLeft: 12 + depth * 20 }}
            onClick={() => props.onSelect(node.id)}
            onContextMenu={(event) => {
              if (!props.onNodeContextMenu) return;
              event.preventDefault();
              props.onNodeContextMenu(node.id, event);
            }}
            onKeyDown={(event) => handleKeyDown(event, index, node)}
          >
            <span className="plot-list-title">{node.title}</span>
            <span className="plot-list-meta">
              {archivedParent ? '父节点属于归档角色剧情 · ' : ''}
              {ORIGIN_LABEL[node.origin]}
              {node.attributes.place ? ` · ${node.attributes.place}` : ''}
            </span>
            <button
              type="button"
              className="plot-list-delete"
              aria-label={`删除节点 ${node.title}`}
              onClick={(event) => {
                event.stopPropagation();
                props.onDelete(node.id);
              }}
            >
              删除
            </button>
          </div>
        );
      })}
      {virtualized && end < rows.length ? (
        <div role="none" aria-hidden="true" style={{ height: (rows.length - end) * PLOT_LIST_ROW_HEIGHT }} />
      ) : null}
    </div>
  );
}
