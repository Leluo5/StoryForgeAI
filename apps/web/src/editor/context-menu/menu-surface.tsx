import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import type { MenuGroupModel, MenuItemModel } from '../types';
import { filterMenuItems } from '../commands/tree';
import { MenuItem } from './menu-item';

// ───────────────────────────── 菜单主体（T06） ─────────────────────────────
// 真源：M-Ed-1 交互细则 §2.2 / §3.3 键盘模型 / §3.13 菜单内搜索（D27）。
// MenuSurface 只做渲染与键盘导航，不做定位/焦点归还（归 T07 Portal）。
// roving tabindex：焦点在菜单内循环，Tab 是唯一出口（§3.3 焦点陷阱）。

export interface MenuSurfaceProps {
  /** 五组菜单（构建后的命令树） */
  groups: readonly MenuGroupModel[];
  /** 是否显示搜索输入行（D27 菜单内搜索） */
  searchActive: boolean;
  /** 搜索词（受控） */
  query: string;
  /** 搜索词变化（进入搜索态由组件自身控制，仅上报内容） */
  onQueryChange: (query: string) => void;
  /** 关闭（Esc 一级 / Tab） */
  onClose: () => void;
  /** 执行一项（Enter / Space / 点击） */
  onInvoke: (item: MenuItemModel) => void;
  /** 展开子菜单（→ / 点击带子项） */
  onOpenSubmenu?: (item: MenuItemModel) => void;
  /** 收起子菜单（←，回到一级） */
  onCloseSubmenu?: () => void;
  /** 是否有展开的子菜单（决定 ← 是否消费） */
  hasSubmenuOpen?: boolean;
}

/** 扁平化当前可见命令（保持五组顺序），供 roving 遍历 */
function flattenVisible(groups: readonly MenuGroupModel[]): MenuItemModel[] {
  const out: MenuItemModel[] = [];
  for (const group of groups) {
    for (const item of group.items) {
      if (!item.hidden) out.push(item);
    }
  }
  return out;
}

/**
 * 菜单主体：分组标题吸顶、roving tabindex、方向键循环、Home/End、字符键搜索。
 * 禁用项参与遍历（可读到禁用原因）但不执行（§3.3）。
 */
export function MenuSurface({
  groups,
  searchActive,
  query,
  onQueryChange,
  onClose,
  onInvoke,
  onOpenSubmenu,
  onCloseSubmenu,
  hasSubmenuOpen = false,
}: MenuSurfaceProps) {
  const [activeIndex, setActiveIndex] = useState(0);
  const listRef = useRef<HTMLDivElement>(null);

  // 当前可见项（搜索过滤后的扁平列表）
  const visibleItems = useMemo(() => {
    const flat = flattenVisible(groups);
    return searchActive ? filterMenuItems(flat, query) : flat;
  }, [groups, searchActive, query]);

  // 当前激活项（roving）
  const activeItem = visibleItems[activeIndex] ?? null;

  // 激活项保持在下标范围内（搜索过滤后下标可能越界）
  useEffect(() => {
    if (activeIndex >= visibleItems.length) setActiveIndex(Math.max(0, visibleItems.length - 1));
  }, [visibleItems.length, activeIndex]);

  // 移动焦点到当前激活项（roving tabindex 聚焦）
  useEffect(() => {
    const el = listRef.current?.querySelector<HTMLElement>(`[data-menu-item="${activeItem?.id ?? ''}"]`);
    if (el && activeItem) el.focus();
  }, [activeItem?.id]);

  // 进入搜索态：监听可打印字符（D27）；由父层控制 searchActive，这里只上报内容
  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    // 搜索输入行获得焦点时，键盘事件由 input 自身处理，不拦截
    if ((event.target as HTMLElement).tagName === 'INPUT') return;

    switch (event.key) {
      case 'ArrowDown': {
        event.preventDefault();
        if (visibleItems.length === 0) return;
        setActiveIndex((i) => (i + 1) % visibleItems.length);
        break;
      }
      case 'ArrowUp': {
        event.preventDefault();
        if (visibleItems.length === 0) return;
        setActiveIndex((i) => (i - 1 + visibleItems.length) % visibleItems.length);
        break;
      }
      case 'Home': {
        event.preventDefault();
        if (visibleItems.length > 0) setActiveIndex(0);
        break;
      }
      case 'End': {
        event.preventDefault();
        if (visibleItems.length > 0) setActiveIndex(visibleItems.length - 1);
        break;
      }
      case 'ArrowRight': {
        event.preventDefault();
        if (activeItem) onOpenSubmenu?.(activeItem);
        break;
      }
      case 'ArrowLeft': {
        event.preventDefault();
        if (hasSubmenuOpen) onCloseSubmenu?.();
        break;
      }
      case 'Enter':
      case ' ': {
        event.preventDefault();
        if (activeItem && activeItem.available) onInvoke(activeItem);
        break;
      }
      case 'Escape': {
        event.preventDefault();
        onClose();
        break;
      }
      case 'Tab': {
        // Tab 是唯一出口（§3.3）：让焦点正常前进，不困住
        onClose();
        break;
      }
      default: {
        // 可打印字符 → 进入搜索态（D27）；IME 组合期间不过滤
        if (event.key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey) {
          onQueryChange(query + event.key);
        }
      }
    }
  };

  return (
    <div
      role="menu"
      aria-orientation="vertical"
      className="editor-menu-surface"
      onKeyDown={handleKeyDown}
      ref={listRef}
    >
      {searchActive && (
        <input
          className="editor-menu-search"
          role="searchbox"
          aria-label="搜索命令"
          value={query}
          autoFocus
          onChange={(e) => onQueryChange(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Escape') {
              e.preventDefault();
              onClose();
            }
            e.stopPropagation();
          }}
        />
      )}
      {groups.map((group) => {
        const items = searchActive ? filterMenuItems(group.items, query) : group.items;
        if (items.length === 0) return null;
        return (
          <div key={group.id} className="editor-menu-group" role="group" aria-label={group.label}>
            <div className="editor-menu-group-title">{group.label}</div>
            {items.map((item) => (
              <MenuItem
                key={item.id}
                item={item}
                active={item.id === activeItem?.id}
                onActivate={() => setActiveIndex(visibleItems.indexOf(item))}
                onInvoke={() => {
                  if (item.available) onInvoke(item);
                  else if (item.children?.length) onOpenSubmenu?.(item);
                }}
                onHoverIntent={() => onOpenSubmenu?.(item)}
              />
            ))}
          </div>
        );
      })}
    </div>
  );
}
