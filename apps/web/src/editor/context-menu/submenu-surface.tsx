import type { MenuItemModel } from '../types';

// ───────────────────────────── 子菜单（T06） ─────────────────────────────
// 真源：M-Ed-1 交互细则 §2.2 / §3.2（子菜单左右翻转）/ §3.3（二级键盘）。
// 最多 1 层二级菜单（§3.2-8），不出现三级。定位翻转由 T07 Portal 计算后传入 style。

export interface SubmenuSurfaceProps {
  /** 父项（决定子菜单标题与锚定） */
  parent: MenuItemModel;
  /** 子菜单项（二级） */
  items: readonly MenuItemModel[];
  /** 定位结果（top/left/placement）由 T07 计算；缺省用父项右上角 */
  position?: { top: number; left: number; placement: string };
  /** 当前激活子项 id（roving） */
  activeIndex: number;
  /** 激活变化（roving 焦点） */
  onActiveIndexChange: (index: number) => void;
  /** 执行一项 */
  onInvoke: (item: MenuItemModel) => void;
  /** 收起（← / Esc） */
  onClose: () => void;
}

export function SubmenuSurface({
  parent,
  items,
  position,
  activeIndex,
  onActiveIndexChange,
  onInvoke,
  onClose,
}: SubmenuSurfaceProps) {
  const visible = items.filter((item) => !item.hidden);
  const active = visible[activeIndex];

  return (
    <div
      role="menu"
      aria-label={parent.label}
      className="editor-submenu-surface"
      style={position ? { top: position.top, left: position.left } : undefined}
    >
      {visible.map((item, index) => {
        const disabled = !item.available;
        return (
          <div
            key={item.id}
            role="menuitem"
            data-menu-item={item.id}
            tabIndex={index === activeIndex ? 0 : -1}
            aria-disabled={disabled || undefined}
            aria-describedby={disabled && item.reason ? `submenu-item-desc-${item.id}` : undefined}
            className={`editor-menu-item${index === activeIndex ? ' is-active' : ''}${disabled ? ' is-disabled' : ''}`}
            onMouseEnter={() => onActiveIndexChange(index)}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => {
              if (item.available) onInvoke(item);
            }}
            onKeyDown={(e) => {
              if (e.key === 'ArrowDown') {
                e.preventDefault();
                if (visible.length > 0) onActiveIndexChange((index + 1) % visible.length);
              } else if (e.key === 'ArrowUp') {
                e.preventDefault();
                if (visible.length > 0) onActiveIndexChange((index - 1 + visible.length) % visible.length);
              } else if (e.key === 'Escape' || e.key === 'ArrowLeft') {
                e.preventDefault();
                onClose();
              } else if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                if (item.available) onInvoke(item);
              }
            }}
            title={disabled && item.reason ? item.reason : undefined}
          >
            {item.checked && (
              <span className="editor-menu-item-check" aria-hidden="true">✓</span>
            )}
            <span className="editor-menu-item-label">{item.label}</span>
            {item.checked && <span className="sr-only">（当前默认）</span>}
            {item.shortcut && <span className="editor-menu-item-shortcut">{item.shortcut}</span>}
            {disabled && item.reason && (
              <span id={`submenu-item-desc-${item.id}`} className="editor-menu-item-desc sr-only">
                {item.reason}
              </span>
            )}
          </div>
        );
      })}
      {visible.length === 0 && <div className="editor-menu-empty">无可用项</div>}
      {/* 保持 active 引用以触发焦点 */}
      {active ? <span data-active-id={active.id} className="sr-only" /> : null}
    </div>
  );
}
