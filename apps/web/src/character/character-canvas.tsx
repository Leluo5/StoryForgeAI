import { memo, useEffect, useId, useMemo, useRef, useState, type JSX, type PointerEvent as ReactPointerEvent } from 'react';
import type { CharacterBoardResponse, CharacterRelation } from '@storyforge/contracts';
import { CHARACTER_CARD_HEIGHT, CHARACTER_CARD_WIDTH, clampCharacterPosition } from './character-layout';
import { groupCharacterRelations } from './character-graph';
import type { CharacterPoint, CharacterPositionUpdate } from './character-state';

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

interface PanState {
  startX: number;
  startY: number;
  originX: number;
  originY: number;
}

interface Props {
  characters: CharacterBoardResponse['characters'];
  relations: CharacterRelation[];
  positions: Record<string, CharacterPoint>;
  zoom: number;
  pan: { x: number; y: number };
  selectedCharacterId: string | null;
  selectedRelationId: string | null;
  /** ego 聚焦命中节点；null / 缺省表示全图不降权（卷 S4 D-8） */
  egoIds?: Set<string> | null | undefined;
  /** 聚焦中心节点（中心态样式） */
  focusedCharacterId?: string | null | undefined;
  onSelectCharacter: (characterId: string) => void;
  onSelectRelation: (relationId: string) => void;
  onMove: (updates: CharacterPositionUpdate[]) => void;
  onZoom: (direction: 1 | -1) => void;
  onPan: (pan: { x: number; y: number }) => void;
}

const DIMENSION_KEYS = ['country_region', 'faith', 'faction', 'race', 'occupation', 'age_band'] as const;

/** 聚合边展开时并行边的间距（px） */
const EDGE_GROUP_GAP = 18;
/** 聚合边折叠态颜色：中性色，具体关系类型/颜色展开后逐条还原 */
const AGGREGATE_EDGE_COLOR = '#8b93a7';

function dashArrayFor(lineStyle: string): string | undefined {
  if (lineStyle === 'dashed') return '8 6';
  if (lineStyle === 'dotted') return '2 4';
  return undefined;
}

function center(point: CharacterPoint): { x: number; y: number } {
  return { x: point.x + CHARACTER_CARD_WIDTH / 2, y: point.y + CHARACTER_CARD_HEIGHT / 2 };
}

/** 同一对节点的并行边按垂直方向错开，避免展开后互相覆盖 */
function offsetSegment(
  from: { x: number; y: number },
  to: { x: number; y: number },
  index: number,
  total: number
): { from: { x: number; y: number }; to: { x: number; y: number } } {
  if (total <= 1) return { from, to };
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const length = Math.hypot(dx, dy) || 1;
  const normalX = -dy / length;
  const normalY = dx / length;
  const shift = (index - (total - 1) / 2) * EDGE_GROUP_GAP;
  return {
    from: { x: from.x + normalX * shift, y: from.y + normalY * shift },
    to: { x: to.x + normalX * shift, y: to.y + normalY * shift }
  };
}

function chipWidthFor(text: string): number {
  return Math.max(28, text.length * 7 + 12);
}

interface CardProps {
  character: CharacterBoardResponse['characters'][number];
  position: CharacterPoint;
  selected: boolean;
  dragging: boolean;
  dimmed: boolean;
  focusCenter: boolean;
  onPointerDown: (event: ReactPointerEvent<HTMLButtonElement>) => void;
  onPointerMove: (event: ReactPointerEvent<HTMLButtonElement>) => void;
  onPointerUp: (event: ReactPointerEvent<HTMLButtonElement>) => void;
  onClick: () => void;
}

const CharacterCard = memo(function CharacterCard({ character, position, selected, dragging, dimmed, focusCenter, onPointerDown, onPointerMove, onPointerUp, onClick }: CardProps): JSX.Element {
  const dims = DIMENSION_KEYS
    .map((key) => character.six_dim[key])
    .filter((value): value is string => value != null && value !== '');
  const meta = character.status === 'archived' ? '已归档' : character.six_dim.occupation ?? character.six_dim.age_band ?? '';
  // 可访问名必须包含全部可见文字（WCAG 2.5.3），否则 label-content-name-mismatch
  const accessibleName = [
    character.name,
    meta,
    ...dims.slice(0, 3),
    character.status === 'archived' ? '已归档' : ''
  ].filter((value) => value !== '').join('，');
  return (
    <button
      type="button"
      data-character-id={character.id}
      data-character-status={character.status}
      // ego 聚焦降权：dimmed 仅降透明，仍可点击切换焦点节点
      data-character-dimmed={dimmed ? 'true' : 'false'}
      className={`character-card${selected ? ' is-selected' : ''}${dragging ? ' is-dragging' : ''}${character.status === 'archived' ? ' is-archived' : ''}${dimmed ? ' is-dimmed' : ''}${focusCenter ? ' is-focus-center' : ''}`}
      style={{ left: position.x, top: position.y, width: CHARACTER_CARD_WIDTH, height: CHARACTER_CARD_HEIGHT }}
      aria-pressed={selected}
      aria-label={accessibleName}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onClick={onClick}
    >
      <span className="character-card__name">{character.name}</span>
      {meta ? <span className="character-card__meta">{meta}</span> : null}
      {dims.length > 0 ? (
        <span className="character-card__tags">
          {dims.slice(0, 3).map((value) => (
            <span key={value} className="character-card__tag">{value}</span>
          ))}
        </span>
      ) : null}
    </button>
  );
});

/** 角色版图画布：绝对定位卡片 + SVG 连线 + 平移缩放 + 拖拽批量提交（T33）；ego 聚焦与边聚合见卷 S4 D-8 */
export function CharacterCanvas(props: Props): JSX.Element {
  const markerId = `character-arrow-${useId().replace(/[^a-zA-Z0-9_-]/g, '')}`;
  const containerRef = useRef<HTMLDivElement>(null);
  const [drag, setDrag] = useState<DragState | null>(null);
  const [pan, setPan] = useState<PanState | null>(null);
  // 展开态的聚合边 key；只存在画布本地，不写回契约
  const [expandedGroups, setExpandedGroups] = useState<Set<string>>(new Set());
  const visibleIds = useMemo(() => new Set(props.characters.map((character) => character.id)), [props.characters]);
  const egoIds = props.egoIds ?? null;
  const edgeGroups = useMemo(
    () => groupCharacterRelations(props.relations, visibleIds),
    [props.relations, visibleIds]
  );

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

  function positioned(characterId: string): CharacterPoint | null {
    const base = props.positions[characterId];
    if (!base) return null;
    if (drag && drag.id === characterId) {
      return { x: base.x + drag.dx, y: base.y + drag.dy };
    }
    return base;
  }

  function toggleGroup(key: string): void {
    setExpandedGroups((current) => {
      const next = new Set(current);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }

  function handleCardPointerDown(event: ReactPointerEvent<HTMLButtonElement>, characterId: string) {
    // 卡片拖拽不触发背景平移
    event.stopPropagation();
    try { event.currentTarget.setPointerCapture?.(event.pointerId); } catch { /* jsdom/旧浏览器忽略 */ }
    const base = props.positions[characterId];
    if (!base) return;
    setDrag({
      id: characterId,
      startX: event.clientX,
      startY: event.clientY,
      originX: base.x,
      originY: base.y,
      dx: 0,
      dy: 0,
      moved: false
    });
  }

  function handleCardPointerMove(event: ReactPointerEvent<HTMLButtonElement>) {
    if (!drag) return;
    const dx = (event.clientX - drag.startX) / props.zoom;
    const dy = (event.clientY - drag.startY) / props.zoom;
    if (Math.abs(dx) > 2 || Math.abs(dy) > 2) {
      setDrag({ ...drag, dx, dy, moved: true });
    }
  }

  function handleCardPointerUp(event: ReactPointerEvent<HTMLButtonElement>) {
    if (!drag) return;
    try { event.currentTarget.releasePointerCapture?.(event.pointerId); } catch { /* jsdom/旧浏览器忽略 */ }
    if (drag.moved) {
      props.onMove([
        {
          character_id: drag.id,
          x: clampCharacterPosition(drag.originX + drag.dx),
          y: clampCharacterPosition(drag.originY + drag.dy)
        }
      ]);
    }
    setDrag(null);
  }

  function handleBackgroundPointerDown(event: ReactPointerEvent<HTMLDivElement>) {
    if (event.button !== 0) return;
    try { containerRef.current?.setPointerCapture?.(event.pointerId); } catch { /* jsdom/旧浏览器忽略 */ }
    setPan({ startX: event.clientX, startY: event.clientY, originX: props.pan.x, originY: props.pan.y });
  }

  function handleBackgroundPointerMove(event: ReactPointerEvent<HTMLDivElement>) {
    if (!pan) return;
    props.onPan({ x: pan.originX + (event.clientX - pan.startX), y: pan.originY + (event.clientY - pan.startY) });
  }

  function handleBackgroundPointerUp(event: ReactPointerEvent<HTMLDivElement>) {
    if (!pan) return;
    containerRef.current?.releasePointerCapture?.(event.pointerId);
    setPan(null);
  }

  /** 单条关系的既有渲染：颜色 / 线型 / 箭头 / 标签 chip 全部保留 */
  function renderSingleRelation(relation: CharacterRelation, from: CharacterPoint, to: CharacterPoint, dimmed: boolean): JSX.Element {
    const a = center(from);
    const b = center(to);
    const midX = (a.x + b.x) / 2;
    const midY = (a.y + b.y) / 2;
    const chipWidth = chipWidthFor(relation.tag);
    const isSelected = props.selectedRelationId === relation.id;
    return (
      <g
        key={relation.id}
        data-character-relation={relation.id}
        data-relation-directed={relation.directed}
        className={dimmed ? 'is-dimmed' : undefined}
      >
        <path
          d={`M ${a.x} ${a.y} L ${b.x} ${b.y}`}
          className={`character-edge${isSelected ? ' is-selected' : ''}`}
          stroke={relation.color}
          strokeDasharray={dashArrayFor(relation.line_style)}
          markerEnd={relation.directed ? `url(#${markerId})` : undefined}
          onClick={() => props.onSelectRelation(relation.id)}
        />
        <g className="character-edge-label" transform={`translate(${midX}, ${midY})`} onClick={() => props.onSelectRelation(relation.id)}>
          <rect x={-chipWidth / 2} y={-9} width={chipWidth} height={18} rx={4} />
          <text x={0} y={4} textAnchor="middle">{relation.tag}</text>
        </g>
      </g>
    );
  }

  return (
    <div
      ref={containerRef}
      className="character-canvas"
      role="application"
      aria-label="角色版图画布，可拖拽角色卡调整位置"
      // eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- 画布拖拽容器 role=application：tabIndex 提供键盘/读屏焦点入口
      tabIndex={0}
      onPointerDown={handleBackgroundPointerDown}
      onPointerMove={handleBackgroundPointerMove}
      onPointerUp={handleBackgroundPointerUp}
    >
      <div
        className="character-canvas-plane"
        style={{ transform: `translate(${props.pan.x}px, ${props.pan.y}px) scale(${props.zoom})` }}
      >
        <svg className="character-links" width="1" height="1" aria-hidden="true">
          <defs>
            <marker id={markerId} viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
              <path d="M 0 0 L 10 5 L 0 10 z" fill="context-stroke" />
            </marker>
          </defs>
          {edgeGroups.map((group) => {
            const from = positioned(group.source_id);
            const to = positioned(group.target_id);
            if (!from || !to) return null;
            const dimmed = egoIds ? !(egoIds.has(group.source_id) && egoIds.has(group.target_id)) : false;
            if (group.relations.length === 1) {
              return renderSingleRelation(group.relations[0]!, from, to, dimmed);
            }

            const count = group.relations.length;
            const a = center(from);
            const b = center(to);
            const midX = (a.x + b.x) / 2;
            const midY = (a.y + b.y) / 2;
            const label = `×${count}`;
            const chipWidth = chipWidthFor(label);
            const expanded = expandedGroups.has(group.key);
            const dimmedClass = dimmed ? ' is-dimmed' : '';
            return (
              <g
                key={group.key}
                data-character-edge-group={group.key}
                data-edge-count={count}
                data-edge-expanded={expanded ? 'true' : 'false'}
                className={`character-edge-group${dimmedClass}`}
              >
                {expanded ? null : (
                  <path
                    d={`M ${a.x} ${a.y} L ${b.x} ${b.y}`}
                    className="character-edge character-edge--aggregate"
                    stroke={AGGREGATE_EDGE_COLOR}
                    onClick={() => toggleGroup(group.key)}
                  />
                )}
                {expanded
                  ? group.relations.map((relation, index) => {
                      const segment = offsetSegment(
                        center(positioned(relation.source_id) ?? from),
                        center(positioned(relation.target_id) ?? to),
                        index,
                        count
                      );
                      const relationMidX = (segment.from.x + segment.to.x) / 2;
                      const relationMidY = (segment.from.y + segment.to.y) / 2;
                      const relationChipWidth = chipWidthFor(relation.tag);
                      const isSelected = props.selectedRelationId === relation.id;
                      return (
                        <g key={relation.id} data-character-relation={relation.id} data-relation-directed={relation.directed}>
                          <path
                            d={`M ${segment.from.x} ${segment.from.y} L ${segment.to.x} ${segment.to.y}`}
                            className={`character-edge${isSelected ? ' is-selected' : ''}`}
                            stroke={relation.color}
                            strokeDasharray={dashArrayFor(relation.line_style)}
                            markerEnd={relation.directed ? `url(#${markerId})` : undefined}
                            onClick={() => props.onSelectRelation(relation.id)}
                          />
                          <g
                            className="character-edge-label"
                            transform={`translate(${relationMidX}, ${relationMidY})`}
                            onClick={() => props.onSelectRelation(relation.id)}
                          >
                            <rect x={-relationChipWidth / 2} y={-9} width={relationChipWidth} height={18} rx={4} />
                            <text x={0} y={4} textAnchor="middle">{relation.tag}</text>
                          </g>
                        </g>
                      );
                    })
                  : null}
                <g
                  className="character-edge-label character-edge-count"
                  transform={`translate(${midX}, ${midY})`}
                  onClick={() => toggleGroup(group.key)}
                >
                  {/* 点击区域与提示：展开后逐条显示原始关系，再点收起 */}
                  <title>{expanded ? `${count} 条关系，点击收起` : `${count} 条关系，点击展开`}</title>
                  <rect x={-chipWidth / 2} y={-9} width={chipWidth} height={18} rx={4} />
                  <text x={0} y={4} textAnchor="middle">{label}</text>
                </g>
              </g>
            );
          })}
        </svg>

        {props.characters.map((character) => {
          const position = positioned(character.id);
          if (!position) return null;
          return (
            <CharacterCard
              key={character.id}
              character={character}
              position={position}
              selected={props.selectedCharacterId === character.id}
              dragging={drag?.id === character.id}
              dimmed={egoIds ? !egoIds.has(character.id) : false}
              focusCenter={props.focusedCharacterId === character.id}
              onPointerDown={(event) => handleCardPointerDown(event, character.id)}
              onPointerMove={handleCardPointerMove}
              onPointerUp={handleCardPointerUp}
              onClick={() => props.onSelectCharacter(character.id)}
            />
          );
        })}
      </div>
      {props.characters.length === 0 ? (
        <p className="character-canvas-empty">没有匹配的角色，调整筛选条件后再试。</p>
      ) : null}
    </div>
  );
}
