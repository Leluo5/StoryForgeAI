import { useEffect, useId, useMemo, useRef, useState, type UIEvent, type KeyboardEvent } from 'react';
import type {
  CommandId,
  EntitySearchModel,
  EntitySearchOption,
  MenuCloseReason,
  MenuItemModel
} from '../types';
import {
  ENTITY_SEARCH_ROW_HEIGHT,
  ENTITY_SEARCH_VIRTUAL_THRESHOLD,
  ENTITY_SEARCH_VIEWPORT_FALLBACK,
  entitySearchScrollTopFor,
  entitySearchWindow
} from './entity-search-window';

// ───────────────────────────── 实体子菜单「搜索优先」面板（D-2=C） ─────────────────────────────
// 真源：写作工作台-规格闭环规划方案 §3.4 D-2=C。
// 边界：
//  - 只过滤菜单打开瞬间拿到的全量索引（零请求、零契约变更）；
//  - 保留菜单既有键盘模型：↑/↓ 移动、Enter 确认、Esc/← 返回候选列表；
//  - 读屏：搜索框以 aria-activedescendant 指向当前项，命中数量经 aria-live 播报；
//  - 无命中给出明确空态，不做静默回退。

/** 本地过滤：名字 / 别名 / 身份（不区分大小写的包含匹配；空查询返回全量） */
export function filterEntitySearchOptions(
  options: readonly EntitySearchOption[],
  query: string
): EntitySearchOption[] {
  const keyword = query.trim().toLowerCase();
  if (!keyword) return [...options];
  return options.filter((option) =>
    option.keywords.some((text) => text.toLowerCase().includes(keyword))
  );
}

/** 命中数量文案（可见 + 读屏共用） */
export function entitySearchCountLabel(count: number): string {
  return `匹配 ${count} 个角色`;
}

/** 候选 → 菜单项（回查父命令，以 entityId 携带目标） */
function toMenuItem(model: EntitySearchModel, option: EntitySearchOption): MenuItemModel {
  return {
    id: `${model.parentId}:${option.id}` as CommandId,
    label: option.label,
    available: true,
    hidden: false,
    parentId: model.parentId,
    entityId: option.id
  };
}

export interface EntitySearchSurfaceProps {
  /** 搜索面板模型（全量候选 + 空态文案） */
  model: EntitySearchModel;
  /** 选中候选：由 Portal 走父命令（携带 entityId） */
  onInvoke: (item: MenuItemModel) => void;
  /** 返回候选列表（Esc / ← / 返回按钮） */
  onBack: () => void;
  /** Tab 退出菜单（与菜单既有 Tab 关闭口径一致） */
  onClose?: ((reason?: MenuCloseReason) => void) | undefined;
  /** 挂载时聚焦搜索框 */
  autoFocus?: boolean;
}

/**
 * 搜索面板：输入即本地过滤，↑/↓ 循环移动高亮，Enter 确认，Esc/← 返回。
 * 输入法组合期间不拦截按键（回车用于上屏，不触发选中）。
 */
export function EntitySearchSurface({
  model,
  onInvoke,
  onBack,
  onClose,
  autoFocus = true
}: EntitySearchSurfaceProps) {
  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);
  const listRef = useRef<HTMLDivElement>(null);
  const listId = useId();
  const countId = `${listId}-count`;
  const searchInputRef = useRef<HTMLInputElement>(null);

  // P1-13 窗口化：命中数超阈值时只渲染可视窗口 ± overscan（滚动 / 测量驱动，见 entity-search-window.ts）
  const [scrollTop, setScrollTop] = useState(0);
  const [viewportHeight, setViewportHeight] = useState(0);

  // 挂载时聚焦搜索框（替代 autoFocus 属性；jsx-a11y/no-autofocus）
  useEffect(() => {
    if (autoFocus) searchInputRef.current?.focus();
  }, [autoFocus]);
  const activeOptionId = (id: string): string => `${listId}-option-${id}`;

  const matches = useMemo(() => filterEntitySearchOptions(model.options, query), [model.options, query]);
  const active = matches[activeIndex] ?? null;
  const listWindow = entitySearchWindow(matches.length, scrollTop, viewportHeight, activeIndex);

  // 容器高度：优先实测 clientHeight（首帧为 0 时用 CSS 上限兜底）
  useEffect(() => {
    const height = listRef.current?.clientHeight ?? 0;
    if (height > 0) setViewportHeight(height);
  }, []);

  const handleListScroll = (event: UIEvent<HTMLDivElement>): void => {
    setScrollTop(event.currentTarget.scrollTop);
  };

  // 窗口化模式下把第 index 行滚进可视区（非窗口化沿用既有 scrollIntoView 口径）
  const ensureRowVisible = (index: number): void => {
    const list = listRef.current;
    if (!list) return;
    if (matches.length <= ENTITY_SEARCH_VIRTUAL_THRESHOLD) {
      const target = matches[index];
      const element = target
        ? list.querySelector<HTMLElement>(`[data-entity-search-item="${target.id}"]`)
        : null;
      element?.scrollIntoView?.({ block: 'nearest' });
      return;
    }
    const viewport = list.clientHeight || ENTITY_SEARCH_VIEWPORT_FALLBACK;
    const next = entitySearchScrollTopFor(index, list.scrollTop, viewport, list.scrollHeight);
    list.scrollTop = next;
    setScrollTop(next);
  };

  const move = (delta: number): void => {
    if (matches.length === 0) return;
    const next = (activeIndex + delta + matches.length) % matches.length;
    setActiveIndex(next);
    ensureRowVisible(next);
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLInputElement>): void => {
    // 输入法组合中（中文拼音上屏）不拦截按键
    if (event.nativeEvent.isComposing) return;
    switch (event.key) {
      case 'ArrowDown':
        event.preventDefault();
        move(1);
        break;
      case 'ArrowUp':
        event.preventDefault();
        move(-1);
        break;
      case 'Home':
        event.preventDefault();
        setActiveIndex(0);
        ensureRowVisible(0);
        break;
      case 'End':
        event.preventDefault();
        if (matches.length > 0) {
          setActiveIndex(matches.length - 1);
          ensureRowVisible(matches.length - 1);
        }
        break;
      case 'Enter':
        event.preventDefault();
        if (active) onInvoke(toMenuItem(model, active));
        break;
      case 'Escape':
      case 'ArrowLeft':
        event.preventDefault();
        onBack();
        break;
      case 'Tab':
        onClose?.('tab');
        break;
      default:
        break;
    }
  };

  return (
    <div
      className="editor-entity-search"
      role="group"
      aria-label={model.label}
    >
      <input
        ref={searchInputRef}
        className="editor-menu-search"
        role="searchbox"
        type="search"
        aria-label={model.label}
        aria-controls={listId}
        aria-describedby={countId}
        aria-activedescendant={active ? activeOptionId(active.id) : undefined}
        placeholder={`${model.label}（名字 / 别名 / 身份）`}
        value={query}
        onKeyDown={handleKeyDown}
        onChange={(event) => {
          setQuery(event.target.value);
          // 输入即从首个命中重新开始，避免高亮停在上一次过滤的残留下标
          setActiveIndex(0);
          // 新查询从列表顶部开始（窗口化时占位高度随内容变化，显式复位滚动）
          if (listRef.current) listRef.current.scrollTop = 0;
          setScrollTop(0);
        }}
      />
      <p
        className={matches.length === 0 ? 'editor-menu-empty' : 'editor-entity-search-count'}
        id={countId}
        role="status"
        aria-live="polite"
        data-entity-search-count
      >
        {matches.length === 0 ? model.emptyLabel : entitySearchCountLabel(matches.length)}
      </p>
      <div
        className={`editor-entity-search-list${listWindow.virtualized ? ' is-virtual' : ''}`}
        id={listId}
        role="listbox"
        aria-label={model.label}
        ref={listRef}
        onScroll={handleListScroll}
      >
        <div style={{ paddingTop: listWindow.paddingTop, paddingBottom: listWindow.paddingBottom }}>
          {matches.slice(listWindow.start, listWindow.end).map((option, sliceIndex) => {
            const index = listWindow.start + sliceIndex;
            return (
            /* eslint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/interactive-supports-focus -- aria-activedescendant 模式：焦点常驻搜索框，↑↓/Enter 由搜索框统一处理；键盘路径由 entity-search.test.tsx 键盘用例覆盖 */
            <div
              key={option.id}
              id={activeOptionId(option.id)}
              role="option"
              aria-selected={index === activeIndex}
              data-entity-search-item={option.id}
              className={`editor-menu-item${index === activeIndex ? ' is-active' : ''}`}
              onMouseEnter={() => setActiveIndex(index)}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => onInvoke(toMenuItem(model, option))}
            >
              <span className="editor-menu-item-label">{option.label}</span>
            </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}

export default EntitySearchSurface;
