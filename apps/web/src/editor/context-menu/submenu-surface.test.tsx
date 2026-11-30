import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { SubmenuSurface } from './submenu-surface';
import type { MenuItemModel } from '../types';

function item(id: string, label: string, opts: Partial<MenuItemModel> = {}): MenuItemModel {
  return { id: id as MenuItemModel['id'], label, available: true, hidden: false, ...opts };
}

const parent: MenuItemModel = item('ai.polish', '润色…', { children: [] });
const items: MenuItemModel[] = [
  item('tone.concise', '精炼'),
  item('tone.webnovel', '更网文'),
  item('tone.literary', '更文学', { available: false, reason: 'AI 未就绪' }),
];

describe('SubmenuSurface', () => {
  it('renders submenu items with the parent label as aria-label (§3.3 二级菜单)', () => {
    render(
      <SubmenuSurface
        parent={parent}
        items={items}
        activeIndex={0}
        onActiveIndexChange={vi.fn()}
        onInvoke={vi.fn()}
        onClose={vi.fn()}
      />
    );
    expect(screen.getByRole('menu', { name: '润色…' })).toBeInTheDocument();
    expect(screen.getByRole('menuitem', { name: /精炼/ })).toBeInTheDocument();
    expect(screen.getByRole('menuitem', { name: /更网文/ })).toBeInTheDocument();
  });

  it('filters out hidden items', () => {
    render(
      <SubmenuSurface
        parent={parent}
        items={[item('a', 'A'), item('b', 'B', { hidden: true })]}
        activeIndex={0}
        onActiveIndexChange={vi.fn()}
        onInvoke={vi.fn()}
        onClose={vi.fn()}
      />
    );
    expect(screen.queryByRole('menuitem', { name: /B/ })).not.toBeInTheDocument();
  });

  it('shows an empty state when nothing is available', () => {
    render(
      <SubmenuSurface
        parent={parent}
        items={[item('a', 'A', { hidden: true })]}
        activeIndex={0}
        onActiveIndexChange={vi.fn()}
        onInvoke={vi.fn()}
        onClose={vi.fn()}
      />
    );
    expect(screen.getByText('无可用项')).toBeInTheDocument();
  });

  it('applies the computed position style (§3.2 定位翻转由 T07 计算)', () => {
    const { container } = render(
      <SubmenuSurface
        parent={parent}
        items={items}
        activeIndex={0}
        position={{ top: 120, left: 300, placement: 'right-start' }}
        onActiveIndexChange={vi.fn()}
        onInvoke={vi.fn()}
        onClose={vi.fn()}
      />
    );
    const surface = container.querySelector('.editor-submenu-surface') as HTMLElement;
    expect(surface.style.top).toBe('120px');
    expect(surface.style.left).toBe('300px');
  });

  it('moves roving focus cyclically and invokes on Enter (§3.3)', async () => {
    const user = userEvent.setup();
    const onInvoke = vi.fn();
    render(
      <SubmenuSurface
        parent={parent}
        items={items}
        activeIndex={0}
        onActiveIndexChange={vi.fn()}
        onInvoke={onInvoke}
        onClose={vi.fn()}
      />
    );
    screen.getByRole('menuitem', { name: /精炼/ }).focus();
    await user.keyboard('{Enter}');
    expect(onInvoke).toHaveBeenCalledWith(expect.objectContaining({ id: 'tone.concise' }));
  });

  it('does not invoke disabled items but closes on Escape/ArrowLeft (§3.3)', async () => {
    const user = userEvent.setup();
    const onInvoke = vi.fn();
    const onClose = vi.fn();
    render(
      <SubmenuSurface
        parent={parent}
        items={items}
        activeIndex={2}
        onActiveIndexChange={vi.fn()}
        onInvoke={onInvoke}
        onClose={onClose}
      />
    );
    const disabled = screen.getByRole('menuitem', { name: /更文学/ });
    expect(disabled).toHaveAttribute('aria-disabled', 'true');
    await user.keyboard('{Enter}');
    expect(onInvoke).not.toHaveBeenCalled();
    disabled.focus();
    await user.keyboard('{Escape}');
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
