import { Fragment, useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import type { MenuCloseReason, MenuGroupModel, MenuItemModel } from '../types';
import { filterMenuItems } from '../commands/tree';
import { MenuItem } from './menu-item';

// ───────────────────────────── 菜单主体（T06） ─────────────────────────────
// 真源：M-Ed-1 交互细则 §2.2 / §3.3 键盘模型 / §3.13 菜单内搜索（D27）。
// MenuSurface 只做渲染与键盘导航，不做定位/焦点归还（归 T07 Portal）。
// roving tabindex：焦点在菜单内循环，Tab 是唯一出口（§3.3 焦点陷阱）。
// 组间分隔符 `role="separator"`（C-01 / A-01）；打开时首个「可用」项获得焦点（C-02）。

export interface MenuSurfaceProps {
  /** 五组菜单（构建后的命令树） */
  groups: readonly MenuGroupModel[];
  /** 是否显示搜索输入行（D27 菜单内搜索） */
  searchActive: boolean;
  /** 搜索词（受控） */
  query: string;
  /** 搜索词变化（进入搜索态由组件自身控制，仅上报内容） */
  onQueryChange: (query: string) => void;
  /** 关闭（Esc 一级 / Tab）；reason 用于宿主区分是否归还焦点（§3.4） */
  onClose: (reason?: MenuCloseReason) => void;
  /** 执行一项（Enter / Space / 点击） */
  onInvoke: (item: MenuItemModel) => void;
  /** 展开子菜单（→ / Enter / 点击带子项）——键盘语义：立即展开并聚焦首项 */
  onOpenSubmenu?: (item: MenuItemModel) => void;
  /** 鼠标悬停展开子菜单（有 300ms 延迟，C-07/C-08）；缺省退化为 onOpenSubmenu */
  onHoverSubmenu?: (item: MenuItemModel) => void;
  /** 收起子菜单（←，回到一级） */
  onCloseSubmenu?: () => void;
  /** 是否有展开的子菜单（决定 Esc / ← 是否先消费） */
  hasSubmenuOpen?: boolean;
  /** 当前展开子菜单的父项 id（用于父项 aria-expanded，A-04） */
  expandedItemId?: string | null;
  /** 关闭二级菜单（Esc / ←，仅二级）——子菜单实例传入 */
  onEscape?: () => void;
  /** ← 回到上级（子菜单实例传入） */
  onBack?: () => void;
  /** 挂载时是否聚焦激活项（鼠标悬停打开的子菜单不抢焦点，C-08） */
  initialFocus?: boolean;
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

/** 首个可用项下标；全不可用时回退 0（禁用项仍可聚焦读原因） */
function firstAvailableIndex(items: readonly MenuItemModel[]): number {
  const index = items.findIndex((item) => item.available);
  return index >= 0 ? index : 0;
}

/**
 * 菜单主体：分组标题吸顶、组间分隔符、roving tabindex、方向键循环、Home/End、字符键搜索。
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
  onHoverSubmenu,
  onCloseSubmenu,
  hasSubmenuOpen = false,
  expandedItemId = null,
  onEscape,
  onBack,
  initialFocus = true,
}: MenuSurfaceProps) {
  const [activeIndex, setActiveIndex] = useState(() => firstAvailableIndex(flattenVisible(groups)));
  const listRef = useRef<HTMLDivElement>(null);

  // 当前可见项（搜索过滤后的扁平列表）
  const visibleItems = useMemo(() => {
    const flat = flattenVisible(groups);
    return searchActive ? filterMenuItems(flat, query) : flat;
  }, [groups, searchActive, query]);
  // 搜索无匹配时回退执行首项（设计 §5.1「无匹配，回车执行首项」）
  const allItems = useMemo(() => flattenVisible(groups), [groups]);

  // 当前激活项（roving）
  const activeItem = visibleItems[activeIndex] ?? null;

  // 激活项保持在下标范围内（搜索过滤后下标可能越界）
  useEffect(() => {
    if (activeIndex >= visibleItems.length) setActiveIndex(Math.max(0, visibleItems.length - 1));
  }, [visibleItems.length, activeIndex]);

  // 移动焦点到当前激活项（roving tabindex 聚焦）；鼠标悬停打开的子菜单不抢焦点（C-08）
  useEffect(() => {
    if (!initialFocus) return;
    const el = listRef.current?.querySelector<HTMLElement>(`[data-menu-item="${activeItem?.id ?? ''}"]`);
    if (el && activeItem) el.focus();
  }, [activeItem?.id, initialFocus]);

  const searchInputRef = useRef<HTMLInputElement>(null);

  // 搜索框出现时聚焦（替代 autoFocus 属性；jsx-a11y/no-autofocus）
  useEffect(() => {
    if (searchActive) searchInputRef.current?.focus();
  }, [searchActive]);

  // 监听可打印字符（D27）；由父层控制 searchActive，这里只上报内容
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
        if (activeItem?.children?.length) onOpenSubmenu?.(activeItem);
        break;
      }
      case 'ArrowLeft': {
        event.preventDefault();
        // 二级菜单：回到上级（onBack）；一级有展开子菜单时收起子菜单；否则忽略（§3.3）
        if (onBack) onBack();
        else if (hasSubmenuOpen) onCloseSubmenu?.();
        break;
      }
      case 'Enter':
      case ' ': {
        event.preventDefault();
        // W22 §5.1：搜索无匹配时回车执行首项（首个可用项）
        const fallback = visibleItems.length === 0 ? allItems.find((item) => item.available) ?? null : null;
        const target = activeItem ?? fallback;
        if (!target) break;
        // 有子菜单则展开并聚焦首项；否则可用才执行（§3.3）
        if (target.children?.length) onOpenSubmenu?.(target);
        else if (target.available) onInvoke(target);
        break;
      }
      case 'Escape': {
        event.preventDefault();
        // 二级菜单（onEscape）→ 只收起二级；一级有子菜单 → 收起子菜单；否则关闭一级（§3.6 逐级）
        if (onEscape) onEscape();
        else if (hasSubmenuOpen) onCloseSubmenu?.();
        else onClose('esc');
        break;
      }
      case 'Tab': {
        // Tab 是唯一出口（§3.3）：让焦点正常前进，不困住
        onClose('tab');
        break;
      }
      default: {
        // 可打印字符 → 进入搜索态（D27）；IME 组合期间不过滤
        if (event.key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey) {
          // 阻止浏览器默认字符插入：本分支渲染聚焦搜索框后，同一按键的默认插入
          // 会落进搜索框再触发一次 onChange，query 被写成重复字符（如 'b' → 'bb'）
          event.preventDefault();
          onQueryChange(query + event.key);
        }
      }
    }
  };

  // 搜索过滤后渲染的分组（空组隐藏，D27）
  const renderedGroups = groups
    .map((group) => ({
      group,
      items: searchActive ? filterMenuItems(group.items, query) : group.items,
    }))
    .filter((entry) => entry.items.length > 0);

  return (
    <div
      role="menu"
      aria-orientation="vertical"
      tabIndex={-1}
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
          ref={searchInputRef}
          onChange={(e) => onQueryChange(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Escape') {
              e.preventDefault();
              onClose('esc');
            }
            // W22 §5.1：搜索框内回车执行当前项；无匹配时执行首项（搜索框会吞掉冒泡，需在此处理）
            if (e.key === 'Enter') {
              e.preventDefault();
              const target =
                activeItem ??
                visibleItems[firstAvailableIndex(visibleItems)] ??
                allItems.find((item) => item.available) ??
                null;
              if (!target) return;
              if (target.children?.length) onOpenSubmenu?.(target);
              else if (target.available) onInvoke(target);
            }
            e.stopPropagation();
          }}
        />
      )}
      {searchActive && visibleItems.length === 0 && (
        <p className="editor-menu-empty" role="status">
          无匹配，回车执行首项
        </p>
      )}
      {renderedGroups.map(({ group, items }, index) => (
        <Fragment key={group.id}>
          {/* 组间分隔符（C-01 / A-01）：首个渲染组之前不出现 */}
          {index > 0 && <div role="separator" className="editor-menu-separator" aria-orientation="horizontal" />}
          <div className="editor-menu-group" role="group" aria-label={group.label}>
            <div className="editor-menu-group-title">{group.label}</div>
            {items.map((item) => (
              <MenuItem
                key={item.id}
                item={item}
                active={item.id === activeItem?.id}
                submenuOpen={item.id === expandedItemId}
                onActivate={() => setActiveIndex(visibleItems.indexOf(item))}
                onInvoke={() => {
                  if (item.children?.length) onOpenSubmenu?.(item);
                  else if (item.available) onInvoke(item);
                }}
                onHoverIntent={() => {
                  if (onHoverSubmenu) onHoverSubmenu(item);
                  else onOpenSubmenu?.(item);
                }}
              />
            ))}
          </div>
        </Fragment>
      ))}
    </div>
  );
}
