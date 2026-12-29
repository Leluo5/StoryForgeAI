import { useEffect, useId, useRef, useState, type JSX, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent } from 'react';
import type { ArchivedOwnerNode, PlotGroup, PlotLink, PlotNode } from '@storyforge/contracts';
import { NODE_HEIGHT, NODE_WIDTH, clampPosition, type PositionUpdate } from './plot-layout';
import { ORIGIN_LABEL, NODE_STATUS_LABEL } from './plot-state';
import {
  ARCHIVED_EDGE_LABEL,
  ARCHIVED_PARENT_HINT,
  archivedNodeIds,
  archivedNodeMap,
  archivedStubPosition
} from './plot-archived';
import {
  cullNodes,
  segmentInBounds,
  shouldVirtualize,
  viewportBounds,
  type PlotViewportSize
} from './plot-virtual';

interface DragState {
  id: string;
  startX: number;
  startY: number;
  originX: number;
  originY: number;
  dx: number;
  dy: number;
  moved: boolean;
}

interface Props {
  nodes: PlotNode[];
  links: PlotLink[];
  groups: PlotGroup[];
  /** 被归档过滤隐藏的节点（含 stub 坐标），用于单端连线虚线 */
  archivedNodes?: ArchivedOwnerNode[];
  selectedNodeId: string | null;
  selectedLinkId: string | null;
  highlightIds: Set<string>;
  zoom: number;
  pan: { x: number; y: number };
  onSelectNode: (nodeId: string) => void;
  onSelectLink: (linkId: string) => void;
  onDeleteNode: (nodeId: string) => void;
  onMove: (updates: PositionUpdate[]) => void;
  onZoom: (direction: 1 | -1) => void;
  /** W22 粒度扩展：节点右键菜单（不传时保留系统菜单） */
  onNodeContextMenu?: ((node: PlotNode, event: ReactMouseEvent<HTMLButtonElement>) => void) | undefined;
}

function center(node: PlotNode): { x: number; y: number } {
  return { x: node.position.x + NODE_WIDTH / 2, y: node.position.y + NODE_HEIGHT / 2 };
}

/** 剧情画布：只负责渲染与拖拽交互，状态由工作区持有 */
export function PlotCanvas(props: Props): JSX.Element {
  const markerId = `plot-arrow-${useId().replace(/[^a-zA-Z0-9_-]/g, '')}`;
  // M3c-6 T12：因果连线使用独立箭头，阻断用断头线（设计 §7.1）
  const causalMarkerId = `${markerId}-causal`;
  const containerRef = useRef<HTMLDivElement>(null);
  const [drag, setDragState] = useState<DragState | null>(null);
  // 指针事件可能在 React 重新渲染前连续到达（快滑/慢机/WebKit），handler 必须读 ref 而不是渲染闭包里的 drag
  const dragRef = useRef<DragState | null>(null);
  function setDrag(next: DragState | null) {
    dragRef.current = next;
    setDragState(next);
  }
  // T3.3 视口窗口化：容器尺寸用于把平移/缩放换算成逻辑坐标下的可视矩形
  const [viewport, setViewport] = useState<PlotViewportSize>({ width: 0, height: 0 });
  const nodeMap = new Map(props.nodes.map((node) => [node.id, node]));
  const archivedMap = archivedNodeMap(props.archivedNodes ?? []);
  const archivedIds = archivedNodeIds(props.archivedNodes ?? []);

  useEffect(() => {
    const element = containerRef.current;
    if (!element) return;
    const handle = (event: WheelEvent) => {
      event.preventDefault();
      props.onZoom(event.deltaY > 0 ? -1 : 1);
    };
    element.addEventListener('wheel', handle, { passive: false });
    return () => element.removeEventListener('wheel', handle);
  }, [props.onZoom]);

  useEffect(() => {
    const element = containerRef.current;
    if (!element) return;
    const measure = () => {
      setViewport((current) =>
        current.width === element.clientWidth && current.height === element.clientHeight
          ? current
          : { width: element.clientWidth, height: element.clientHeight }
      );
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  // 节点数 ≤ 阈值时整树渲染（与改造前一致）；超过后只渲染可视区 ± 缓冲
  const windowed = shouldVirtualize(props.nodes.length);
  const bounds = viewportBounds(viewport, props.pan, props.zoom);
  const renderedNodes = windowed ? cullNodes(props.nodes, bounds) : props.nodes;

  function handlePointerDown(event: ReactPointerEvent<HTMLButtonElement>, node: PlotNode) {
    // 只处理主键拖拽；右键交给 onContextMenu，避免右键按下进入拖拽态
    if (event.button !== 0) return;
    try {
      event.currentTarget.setPointerCapture?.(event.pointerId);
    } catch {
      // 部分内核在指针未激活时抛 NotFoundError，忽略后仍可基于冒泡的 pointer 事件拖拽
    }
    setDrag({
      id: node.id,
      startX: event.clientX,
      startY: event.clientY,
      originX: node.position.x,
      originY: node.position.y,
      dx: 0,
      dy: 0,
      moved: false
    });
  }

  function handlePointerMove(event: ReactPointerEvent<HTMLButtonElement>) {
    const current = dragRef.current;
    if (!current) return;
    const dx = (event.clientX - current.startX) / props.zoom;
    const dy = (event.clientY - current.startY) / props.zoom;
    if (Math.abs(dx) > 2 || Math.abs(dy) > 2) {
      setDrag({ ...current, dx, dy, moved: true });
    }
  }

  function handlePointerUp(event: ReactPointerEvent<HTMLButtonElement>) {
    const current = dragRef.current;
    if (!current) return;
    try {
      event.currentTarget.releasePointerCapture?.(event.pointerId);
    } catch {
      // 捕获可能已被内核自动释放（pointerup 默认行为），不影响提交位置
    }
    if (current.moved) {
      props.onMove([
        {
          node_id: current.id,
          x: clampPosition(current.originX + current.dx),
          y: clampPosition(current.originY + current.dy)
        }
      ]);
    }
    setDrag(null);
  }

  const positioned = (node: PlotNode) =>
    drag && drag.id === node.id
      ? { x: node.position.x + drag.dx, y: node.position.y + drag.dy }
      : node.position;

  return (
    <div
      ref={containerRef}
      className="plot-canvas"
      role="application"
      aria-label="剧情画布，可拖拽节点调整位置"
      // eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- 画布拖拽容器 role=application：tabIndex 提供键盘/读屏焦点入口
      tabIndex={0}
    >
      <div
        className="plot-canvas-plane"
        style={{ transform: `translate(${props.pan.x}px, ${props.pan.y}px) scale(${props.zoom})` }}
      >
        <svg className="plot-links" width="1" height="1" aria-hidden="true">
          <defs>
            <marker id={markerId} viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
              <path d="M 0 0 L 10 5 L 0 10 z" className="plot-arrow-head" />
            </marker>
            <marker id={causalMarkerId} viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
              <path d="M 0 0 L 10 5 L 0 10 z" className="plot-arrow-head plot-arrow-head-causal" />
            </marker>
          </defs>
          {props.nodes.map((node) => {
            const parent = node.parent_id ? nodeMap.get(node.parent_id) : undefined;
            const archivedParent = node.parent_id ? archivedMap.get(node.parent_id) : undefined;
            if (!parent && !archivedParent) return null;
            const to = positioned(node);
            const from = parent ? positioned(parent) : archivedStubPosition(archivedParent, to);
            // 窗口化：连线包络盒不在可视区内就不进 DOM（两端都在屏外但横穿视口时仍渲染）
            if (windowed && !segmentInBounds(from, to, bounds, NODE_HEIGHT)) return null;
            const path = `M ${from.x + NODE_WIDTH / 2} ${from.y + NODE_HEIGHT} C ${from.x + NODE_WIDTH / 2} ${from.y + NODE_HEIGHT + 40}, ${to.x + NODE_WIDTH / 2} ${to.y - 40}, ${to.x + NODE_WIDTH / 2} ${to.y}`;
            const archived = !parent;
            return (
              <path
                key={`p-${node.id}`}
                data-plot-edge={archived ? 'parent-archived' : 'parent'}
                className={`plot-edge ${archived ? 'plot-edge-archived' : 'plot-edge-parent'}`}
                d={path}
              />
            );
          })}
          {props.links.map((link) => {
            const source = nodeMap.get(link.source_id);
            const target = nodeMap.get(link.target_id);
            const sourceArchived = archivedMap.get(link.source_id);
            const targetArchived = archivedMap.get(link.target_id);
            // 两端都隐藏（或引用缺失）不渲染；仅一端隐藏保留虚线 stub
            if (!source && !target) return null;
            const dashed = !source || !target;
            const fromSource = source
              ? center({ ...source, position: positioned(source) })
              : archivedStubPosition(sourceArchived ?? targetArchived, positioned(target!));
            const toTarget = target
              ? center({ ...target, position: positioned(target) })
              : archivedStubPosition(targetArchived ?? sourceArchived, positioned(source!));
            const midX = (fromSource.x + toTarget.x) / 2;
            const midY = (fromSource.y + toTarget.y) / 2;
            // 窗口化：连线包络盒不在可视区内就不进 DOM
            if (windowed && !segmentInBounds(fromSource, toTarget, bounds)) return null;
            if (dashed) {
              const archivedNodeId = source ? link.target_id : link.source_id;
              return (
                <g key={link.id} data-plot-edge="archived" data-link-id={link.id} data-archived-node-id={archivedNodeId}>
                  <path
                    className="plot-edge plot-edge-archived"
                    d={`M ${fromSource.x} ${fromSource.y} L ${toTarget.x} ${toTarget.y}`}
                  />
                  <text className="plot-edge-archive-label" x={midX} y={midY - 6} textAnchor="middle">
                    {ARCHIVED_EDGE_LABEL}
                  </text>
                </g>
              );
            }
            return (
              <path
                key={link.id}
                data-plot-edge={link.type}
                data-link-id={link.id}
                data-causal-type={link.causal_type ?? undefined}
                className={[
                  'plot-edge',
                  `plot-edge-${link.type === 'linear' ? 'linear' : 'nonlinear'}`,
                  link.causal_type ? `plot-edge-causal plot-edge-causal-${link.causal_type}` : '',
                  props.selectedLinkId === link.id ? 'is-selected' : ''
                ].filter(Boolean).join(' ')}
                d={`M ${fromSource.x} ${fromSource.y} L ${toTarget.x} ${toTarget.y}`}
                markerEnd={
                  link.causal_type === 'block'
                    ? undefined
                    : link.causal_type
                      ? `url(#${causalMarkerId})`
                      : link.type === 'linear'
                        ? `url(#${markerId})`
                        : undefined
                }
                onClick={() => props.onSelectLink(link.id)}
              />
            );
          })}
        </svg>

        {props.groups.map((group) => {
          const members = props.nodes.filter((node) => node.group_id === group.id);
          if (members.length === 0) return null;
          const xs = members.map((node) => node.position.x);
          const ys = members.map((node) => node.position.y);
          const minX = Math.min(...xs) - 28;
          const minY = Math.min(...ys) - 44;
          const width = Math.max(...xs) + NODE_WIDTH + 28 - minX;
          const height = Math.max(...ys) + NODE_HEIGHT + 28 - minY;
          // 窗口化：分组框整体在可视区外时不渲染（成员坐标仍按整树计算，框体几何不变）
          if (
            windowed &&
            (minX >= bounds.maxX || minX + width <= bounds.minX || minY >= bounds.maxY || minY + height <= bounds.minY)
          ) {
            return null;
          }
          return (
            <div
              key={group.id}
              className={`plot-group-box plot-group-${group.kind}`}
              data-group-id={group.id}
              style={{ left: minX, top: minY, width, height }}
            >
              <span className="plot-group-label">{group.name}{group.kind === 'swimlane' ? ' · 泳道' : ''}</span>
            </div>
          );
        })}

        {renderedNodes.map((node) => {
          const position = positioned(node);
          const isSelected = props.selectedNodeId === node.id;
          const isHighlight = props.highlightIds.has(node.id);
          const archivedParent = node.parent_id !== null && archivedIds.has(node.parent_id);
          return (
            <button
              key={node.id}
              type="button"
              data-node-id={node.id}
              data-origin={node.origin}
              data-archived-parent={archivedParent ? 'true' : undefined}
              className={`plot-node${isSelected ? ' is-selected' : ''}${isHighlight ? ' is-highlight' : ''}${archivedParent ? ' has-archived-parent' : ''}`}
              style={{ left: position.x, top: position.y, width: NODE_WIDTH, height: NODE_HEIGHT }}
              aria-pressed={isSelected}
              onPointerDown={(event) => handlePointerDown(event, node)}
              onPointerMove={handlePointerMove}
              onPointerUp={handlePointerUp}
              onClick={() => props.onSelectNode(node.id)}
              onDoubleClick={() => props.onSelectNode(node.id)}
              onContextMenu={(event) => {
                if (!props.onNodeContextMenu) return;
                event.preventDefault();
                props.onNodeContextMenu(node, event);
              }}
              onKeyDown={(event) => {
                if (event.key === 'Delete' || event.key === 'Backspace') {
                  event.preventDefault();
                  props.onDeleteNode(node.id);
                }
              }}
            >
              <span className="plot-node-title">{node.title}</span>
              {archivedParent ? <span className="plot-node-archived-hint">{ARCHIVED_PARENT_HINT}</span> : null}
              {node.summary ? <span className="plot-node-summary">{node.summary}</span> : null}
              {/* 「来源」紧跟标题之后，保证可访问名中「标题 来源 X」连续；状态徽标置后，读屏仍可读到状态文案 */}
              <span className="plot-node-meta">来源 {ORIGIN_LABEL[node.origin]}</span>
              {node.status ? (
                <span className="plot-node-status" data-status={node.status}>
                  {NODE_STATUS_LABEL[node.status]}
                  {node.status_source === 'manual' ? ' · 手改' : ''}
                </span>
              ) : null}
            </button>
          );
        })}
      </div>
      {props.nodes.length === 0 ? (
        <p className="plot-canvas-empty">还没有节点，点击「新增节点」开始搭建剧情结构。</p>
      ) : null}
    </div>
  );
}
