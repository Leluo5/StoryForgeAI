import { SELECTION_COST_LABEL } from '@storyforge/contracts';
import type { MenuItemModel } from '../types';

// ───────────────────────────── 菜单项（T06） ─────────────────────────────
// 真源：M-Ed-1 交互细则 §2.2 / §3.3。
// 禁用项保留 title/aria-describedby 指向禁用原因（§3.3 禁用项参与遍历可读原因）。
// 快捷键用 <kbd> 呈现并暴露 aria-keyshortcuts（C-06 / A-01）；有子菜单项暴露 aria-expanded（A-04）。

export interface MenuItemProps {
  item: MenuItemModel;
  /** 当前 roving 激活项 */
  active: boolean;
  /** 子菜单是否展开（仅对含 children 的项有意义，A-04） */
  submenuOpen?: boolean;
  /** 鼠标进入时激活（roving 焦点跟随） */
  onActivate: () => void;
  /** 点击：可用则执行，带子菜单则展开 */
  onInvoke: () => void;
  /** 悬停意图（有子菜单时延迟展开） */
  onHoverIntent: () => void;
}

export function MenuItem({ item, active, submenuOpen = false, onActivate, onInvoke, onHoverIntent }: MenuItemProps) {
  const disabled = !item.available;
  const hasChildren = !!item.children?.length;

  return (
    // eslint-disable-next-line jsx-a11y/click-events-have-key-events -- 键盘模型由容器层统一处理（↑↓/Enter/Esc，APG menu 模式），菜单项不设独立键处理器
    <div
      role="menuitem"
      data-menu-item={item.id}
      tabIndex={active ? 0 : -1}
      aria-disabled={disabled || undefined}
      aria-haspopup={hasChildren ? 'menu' : undefined}
      aria-expanded={hasChildren ? submenuOpen : undefined}
      aria-keyshortcuts={item.shortcut}
      aria-describedby={disabled && item.reason ? `menu-item-desc-${item.id}` : undefined}
      className={`editor-menu-item${active ? ' is-active' : ''}${disabled ? ' is-disabled' : ''}`}
      onMouseEnter={() => {
        onActivate();
        if (hasChildren) onHoverIntent();
      }}
      onMouseDown={(e) => e.preventDefault()}
      onClick={onInvoke}
      title={disabled && item.reason ? item.reason : undefined}
    >
      <span className="editor-menu-item-label">{item.label}</span>
      {/* W22：推荐标记（只插不重排，命中语义/实体时才出现） */}
      {item.recommended && (
        <span className="editor-menu-item-badge" aria-label="推荐">
          推荐
        </span>
      )}
      {/* W22：耗时三档，只显示短/中/长，不暴露秒数 */}
      {item.cost && (
        <span className="editor-menu-item-cost" aria-label={`预计耗时${SELECTION_COST_LABEL[item.cost]}`}>
          {SELECTION_COST_LABEL[item.cost]}
        </span>
      )}
      {item.shortcut && <kbd className="editor-menu-item-shortcut">{item.shortcut}</kbd>}
      {hasChildren && <span className="editor-menu-item-arrow" aria-hidden="true">▸</span>}
      {disabled && item.reason && (
        <span id={`menu-item-desc-${item.id}`} className="editor-menu-item-desc sr-only">
          {item.reason}
        </span>
      )}
    </div>
  );
}
