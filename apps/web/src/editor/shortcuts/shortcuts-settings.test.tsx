// M-Ed-4 T06：键位设置面板单测。
// 覆盖：默认键位展示、非法组合拒绝、冲突拒绝（§5.2.2/§5.2.3）、
//       合法改键保存（归一化）、恢复单命令默认、恢复全部默认。

import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { ShortcutsSettingsModal } from './shortcuts-settings';

function setup(overrides: Record<string, readonly string[]> = {}) {
  const props = {
    open: true,
    onClose: vi.fn(),
    overrides,
    onSave: vi.fn(),
    onResetOne: vi.fn(),
    onResetAll: vi.fn(),
  };
  render(<ShortcutsSettingsModal {...props} />);
  return props;
}

describe('ShortcutsSettingsModal（M-Ed-4 T06）', () => {
  it('展示全部默认命令与当前生效键位', () => {
    setup();
    expect(screen.getByText('添加评论')).toBeTruthy();
    expect(screen.getByText('AI 润色选区')).toBeTruthy();
    expect(screen.getByText('知识搜索（选区）')).toBeTruthy();
    expect(screen.getByText('标记角色出场')).toBeTruthy();
    expect(screen.getByText('Ctrl+Alt+M')).toBeTruthy();
    expect(screen.getByText('默认：Ctrl+Alt+I')).toBeTruthy();
  });

  it('open=false 时不渲染', () => {
    render(
      <ShortcutsSettingsModal
        open={false}
        onClose={vi.fn()}
        overrides={{}}
        onSave={vi.fn()}
        onResetOne={vi.fn()}
        onResetAll={vi.fn()}
      />
    );
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('非法组合（无修饰键）被拒绝，onSave 不调用（§5.2.3）', () => {
    const props = setup();
    const input = screen.getByLabelText('添加评论键位');
    fireEvent.change(input, { target: { value: 'M' } });
    fireEvent.click(screen.getAllByRole('button', { name: '保存' })[0]!);
    const alert = screen.getByRole('alert')!;
    expect(alert.textContent).toContain('至少需要一个修饰键');
    expect(props.onSave).not.toHaveBeenCalled();
  });

  it('非法组合（只有修饰键）被拒绝', () => {
    const props = setup();
    const input = screen.getByLabelText('添加评论键位');
    fireEvent.change(input, { target: { value: 'Ctrl+Alt' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(screen.getByRole('alert').textContent).toContain('缺少主键');
    expect(props.onSave).not.toHaveBeenCalled();
  });

  it('与其他命令冲突的组合被拒绝，不静默覆盖（§5.2.2）', () => {
    const props = setup();
    const input = screen.getByLabelText('添加评论键位');
    // Ctrl+Alt+I 是 AI 润色的默认键位 → 冲突
    fireEvent.change(input, { target: { value: 'Ctrl+Alt+I' } });
    fireEvent.click(screen.getAllByRole('button', { name: '保存' })[0]!);
    expect(screen.getByRole('alert')!.textContent).toContain('与「AI 润色选区」键位冲突');
    expect(props.onSave).not.toHaveBeenCalled();
  });

  it('合法组合保存并归一化（小写输入 → 规范键位）', () => {
    const props = setup();
    const input = screen.getByLabelText('添加评论键位');
    fireEvent.change(input, { target: { value: 'ctrl+alt+j' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(props.onSave).toHaveBeenCalledWith('comment.add', ['Ctrl+Alt+J']);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('多个等价组合（逗号分隔）一并保存', () => {
    const props = setup();
    const input = screen.getByLabelText('添加评论键位');
    fireEvent.change(input, { target: { value: 'Ctrl+Alt+J, Ctrl+Alt+L' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(props.onSave).toHaveBeenCalledWith('comment.add', ['Ctrl+Alt+J', 'Ctrl+Alt+L']);
  });

  it('已修改项显示徽标与单项恢复默认，点击触发 onResetOne', () => {
    const props = setup({ 'comment.add': ['Ctrl+Alt+J'] });
    expect(screen.getByText('已修改')).toBeTruthy();
    // 当前生效键位被覆盖
    expect(screen.getByText('Ctrl+Alt+J')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '恢复默认' }));
    expect(props.onResetOne).toHaveBeenCalledWith('comment.add');
  });

  it('恢复全部默认触发 onResetAll', () => {
    const props = setup({ 'comment.add': ['Ctrl+Alt+J'] });
    fireEvent.click(screen.getByRole('button', { name: '恢复全部默认' }));
    expect(props.onResetAll).toHaveBeenCalledTimes(1);
  });

  it('改为已有命令自身的默认键位不算冲突（同 id 多组合）', () => {
    const props = setup();
    const input = screen.getByLabelText('添加评论键位');
    // 同 id 改回自己的默认键位，无其他命令占用 → 允许保存
    fireEvent.change(input, { target: { value: 'Ctrl+Alt+M' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(props.onSave).toHaveBeenCalledWith('comment.add', ['Ctrl+Alt+M']);
    expect(screen.queryByRole('alert')).toBeNull();
  });
});
