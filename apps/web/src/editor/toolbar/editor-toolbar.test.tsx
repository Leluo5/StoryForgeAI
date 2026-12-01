import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { EditorToolbar, type ToolbarAction } from './editor-toolbar';

// ─────────────────────────── T14 编辑器工具栏组件单测 ───────────────────────────
// 覆盖：格式按钮渲染/激活/禁用、折叠切换回调、aria 语义、
// 折叠后保留区（extra）仍可达（D11 §3.10）、焦点模式 class。

function makeCommands(): ToolbarAction[] {
  return [
    { key: 'edit.bold', label: '加粗', onClick: vi.fn() },
    { key: 'edit.italic', label: '斜体', onClick: vi.fn() },
    { key: 'edit.clearFormat', label: '清除格式', onClick: vi.fn() },
  ];
}

beforeEach(() => {
  localStorage.clear();
});

describe('EditorToolbar（§3.10 折叠 + D11）', () => {
  it('渲染格式按钮组', () => {
    render(<EditorToolbar collapsed={false} onToggleCollapse={vi.fn()} commands={makeCommands()} />);
    expect(screen.getByRole('button', { name: '加粗' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '斜体' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '清除格式' })).toBeInTheDocument();
  });

  it('点击格式按钮触发 onClick', () => {
    const bold: ToolbarAction = { key: 'edit.bold', label: '加粗', onClick: vi.fn() };
    render(<EditorToolbar collapsed={false} onToggleCollapse={vi.fn()} commands={[bold]} />);
    fireEvent.click(screen.getByRole('button', { name: '加粗' }));
    expect(bold.onClick).toHaveBeenCalledTimes(1);
  });

  it('激活态与禁用态渲染正确', () => {
    const commands: ToolbarAction[] = [
      { key: 'edit.bold', label: '加粗', onClick: vi.fn(), active: true },
      { key: 'edit.italic', label: '斜体', onClick: vi.fn(), disabled: true },
    ];
    render(<EditorToolbar collapsed={false} onToggleCollapse={vi.fn()} commands={commands} />);
    const bold = screen.getByRole('button', { name: '加粗' });
    expect(bold).toHaveAttribute('aria-pressed', 'true');
    expect(bold).toHaveClass('editor-toolbar__btn--active');
    expect(screen.getByRole('button', { name: '斜体' })).toBeDisabled();
  });

  it('折叠按钮 aria-expanded 与折叠态一致（§4.5 FSM）', () => {
    const { rerender } = render(
      <EditorToolbar collapsed={false} onToggleCollapse={vi.fn()} commands={makeCommands()} />
    );
    const toggle = screen.getByRole('button', { name: '折叠工具栏' });
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    // 切换为折叠态
    rerender(<EditorToolbar collapsed={true} onToggleCollapse={vi.fn()} commands={makeCommands()} />);
    expect(screen.getByRole('button', { name: '展开工具栏' })).toHaveAttribute('aria-expanded', 'false');
  });

  it('点击折叠按钮触发 onToggleCollapse', () => {
    const onToggle = vi.fn();
    render(<EditorToolbar collapsed={false} onToggleCollapse={onToggle} commands={makeCommands()} />);
    fireEvent.click(screen.getByRole('button', { name: '折叠工具栏' }));
    expect(onToggle).toHaveBeenCalledTimes(1);
  });

  it('折叠后保留区（extra）仍可达（D11 折叠后模式与字数入口仍可达）', () => {
    const { rerender } = render(
      <EditorToolbar collapsed={false} onToggleCollapse={vi.fn()} commands={makeCommands()}
        extra={<button type="button">字数入口</button>} />
    );
    // 展开态保留区可见
    expect(screen.getByRole('button', { name: '字数入口' })).toBeInTheDocument();
    // 折叠态保留区仍可见（D11）
    rerender(<EditorToolbar collapsed={true} onToggleCollapse={vi.fn()} commands={makeCommands()}
      extra={<button type="button">字数入口</button>} />);
    expect(screen.getByRole('button', { name: '字数入口' })).toBeInTheDocument();
    expect(screen.getByRole('toolbar')).toHaveClass('is-collapsed');
  });

  it('焦点模式叠加 is-focus class（§3.9 焦点模式精简）', () => {
    render(<EditorToolbar collapsed={true} onToggleCollapse={vi.fn()} commands={makeCommands()} isFocus />);
    expect(screen.getByRole('toolbar')).toHaveClass('is-focus');
  });
});
