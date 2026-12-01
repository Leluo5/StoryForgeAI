import type { ReactNode } from 'react';

// ───────────────────────────── 编辑器工具栏（T14） ─────────────────────────────
// 真源：M-Ed-1 交互细则 §3.10 工具栏折叠 + §4.5 工具栏 FSM + DoD D11。
//
// - 精简格式栏：加粗 / 斜体 / 清除格式 等格式动作（由宿主注入 commands）。
// - 右侧折叠按钮：expanded ⇄ collapsed（§4.5）。
// - 折叠后保留：撤销/重做、模式切换、字数入口、保存状态（一行 40px，§3.10）。
//   这些「保留项」由宿主通过 extra 槽注入（页头模式切换 / 底栏字数 / 保存状态），
//   折叠态下保留区仍可见（D11：折叠后模式与字数入口仍可达）。
// - 折叠状态与偏好记忆由 useToolbarCollapse 承担；本组件只做展示 + 触发回调。

export interface ToolbarAction {
  /** 动作 id（D12 三入口一致） */
  key: string;
  /** 标签（可含图标） */
  label: ReactNode;
  onClick: () => void;
  /** 是否激活态 */
  active?: boolean;
  /** 是否禁用（§3.5 禁用矩阵） */
  disabled?: boolean;
  /** 附加 title / aria-label */
  title?: string;
}

export interface EditorToolbarProps {
  /** 实际生效折叠态（含焦点覆盖，由 useToolbarCollapse.effectiveCollapsed 提供） */
  collapsed: boolean;
  /** 切换折叠回调（useToolbarCollapse.toggleCollapse） */
  onToggleCollapse: () => void;
  /** 格式动作组（加粗/斜体/清除格式等，D12 与右键/命令面板同 id） */
  commands: readonly ToolbarAction[];
  /** 右侧保留区（折叠后仍需可达的模式切换/字数入口/保存状态，§3.10） */
  extra?: ReactNode;
  /** 焦点模式（叠加 is-focus class；§3.9 焦点模式顶栏精简） */
  isFocus?: boolean;
}

/** 折叠按钮标签：aria-expanded 语义（展开态点击=折叠，折叠态点击=展开） */
function collapseLabel(collapsed: boolean): string {
  return collapsed ? '展开工具栏' : '折叠工具栏';
}

export function EditorToolbar(props: EditorToolbarProps): React.ReactElement {
  const { collapsed, onToggleCollapse, commands, extra, isFocus = false } = props;
  const classes = [
    'editor-toolbar',
    collapsed ? 'is-collapsed' : 'is-expanded',
    isFocus ? 'is-focus' : '',
  ].filter(Boolean).join(' ');

  return (
    <div className={classes} role="toolbar" aria-label="编辑器工具栏" aria-orientation="horizontal">
      <div className="editor-toolbar__actions">
        {commands.map((command) => (
          <button
            key={command.key}
            type="button"
            className={[
              'editor-toolbar__btn',
              command.active ? 'editor-toolbar__btn--active' : '',
            ].filter(Boolean).join(' ')}
            onClick={command.onClick}
            disabled={command.disabled}
            title={command.title}
            aria-label={command.title}
            aria-pressed={command.active}
          >
            {command.label}
          </button>
        ))}
      </div>
      <span className="editor-toolbar__spacer" />
      {/* 折叠后保留区：模式切换/字数入口/保存状态仍可达（D11 §3.10） */}
      {extra && <div className="editor-toolbar__extra">{extra}</div>}
      <button
        type="button"
        className="editor-toolbar__toggle"
        onClick={onToggleCollapse}
        title={collapseLabel(collapsed)}
        aria-label={collapseLabel(collapsed)}
        aria-expanded={!collapsed}
      >
        <span aria-hidden="true">{collapsed ? '▸' : '▾'}</span>
      </button>
    </div>
  );
}

export default EditorToolbar;
