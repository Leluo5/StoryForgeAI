import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { LayoutPresetBar } from './layout-preset-bar';
import { readLayoutState } from './layout-presets';

function storage() {
  const map = new Map<string, string>();
  return { getItem: (key: string) => map.get(key) ?? null, setItem: (key: string, value: string) => { map.set(key, value); } };
}

describe('LayoutPresetBar (W19 T01/T02)', () => {
  it('renders four built-ins, applies on click and saves the current layout', () => {
    const onApply = vi.fn();
    const onSaveCurrent = vi.fn().mockReturnValue(undefined);
    const onDelete = vi.fn();
    render(<LayoutPresetBar state={readLayoutState(storage())} onApply={onApply} onSaveCurrent={onSaveCurrent} onDelete={onDelete} />);

    expect(screen.getByRole('button', { name: '写作' })).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(screen.getByRole('button', { name: '改稿' }));
    expect(onApply).toHaveBeenCalledWith(expect.objectContaining({ id: 'revising', rightPanel: 'revision' }));

    fireEvent.change(screen.getByLabelText('预设名称'), { target: { value: '我的布局' } });
    fireEvent.click(screen.getByRole('button', { name: '保存布局' }));
    expect(onSaveCurrent).toHaveBeenCalledWith('我的布局');
    expect(screen.queryByRole('button', { name: '删除当前预设' })).toBeNull();
  });

  it('shows the limit error and offers delete for a custom preset', () => {
    const onSaveCurrent = vi.fn().mockReturnValue('LIMIT_REACHED');
    render(<LayoutPresetBar
      state={{
        activeId: 'custom-1',
        customs: [{
          id: 'custom-1', name: '自定义', builtin: false, leftTab: 'chapters', centerTab: 'manuscript',
          rightPanel: 'revision', leftWidth: 260, rightWidth: 300, leftCollapsed: false, rightCollapsed: false
        }]
      }}
      onApply={vi.fn()} onSaveCurrent={onSaveCurrent} onDelete={vi.fn()}
    />);
    fireEvent.click(screen.getByRole('button', { name: '保存布局' }));
    expect(screen.getByRole('alert').textContent).toContain('最多保存 2 个自定义预设');
    fireEvent.click(screen.getByRole('button', { name: '删除当前预设' }));
  });
});
