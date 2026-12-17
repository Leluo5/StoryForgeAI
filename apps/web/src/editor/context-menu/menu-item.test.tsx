import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { MenuItem } from './menu-item';
import type { MenuItemModel } from '../types';

function item(opts: Partial<MenuItemModel> = {}): MenuItemModel {
  return { id: 'edit.copy' as MenuItemModel['id'], label: '复制', available: true, hidden: false, ...opts };
}

describe('MenuItem', () => {
  it('renders label and shortcut', () => {
    render(<MenuItem item={item({ shortcut: 'Ctrl+C' })} active={false} onActivate={vi.fn()} onInvoke={vi.fn()} onHoverIntent={vi.fn()} />);
    expect(screen.getByRole('menuitem', { name: /复制/ })).toBeInTheDocument();
    expect(screen.getByText('Ctrl+C')).toBeInTheDocument();
  });

  it('sets roving tabIndex (active → 0, else -1) (§3.3 roving tabindex)', () => {
    const { rerender } = render(<MenuItem item={item()} active={false} onActivate={vi.fn()} onInvoke={vi.fn()} onHoverIntent={vi.fn()} />);
    expect(screen.getByRole('menuitem')).toHaveAttribute('tabindex', '-1');
    rerender(<MenuItem item={item()} active onActivate={vi.fn()} onInvoke={vi.fn()} onHoverIntent={vi.fn()} />);
    expect(screen.getByRole('menuitem')).toHaveAttribute('tabindex', '0');
  });

  it('exposes the disabled reason via aria-describedby (§3.3 禁用原因可读)', () => {
    render(<MenuItem item={item({ available: false, reason: '当前标签只读' })} active={false} onActivate={vi.fn()} onInvoke={vi.fn()} onHoverIntent={vi.fn()} />);
    const el = screen.getByRole('menuitem');
    expect(el).toHaveAttribute('aria-disabled', 'true');
    expect(el).toHaveAttribute('aria-describedby', 'menu-item-desc-edit.copy');
    expect(screen.getByText('当前标签只读')).toBeInTheDocument();
    expect(el).toHaveAttribute('title', '当前标签只读');
  });

  it('shows the submenu arrow when it has children (§2.2)', () => {
    // 子菜单项 id 只需是 string 构造即可，无需是合法 CommandId；cast 以匹配 MenuItemModel
    const child: MenuItemModel = { id: 'tone.concise' as MenuItemModel['id'], label: '精炼', available: true, hidden: false };
    render(<MenuItem item={item({ children: [child] })} active={false} onActivate={vi.fn()} onInvoke={vi.fn()} onHoverIntent={vi.fn()} />);
    expect(screen.getByRole('menuitem')).toHaveAttribute('aria-haspopup', 'menu');
    expect(screen.getByText('▸')).toBeInTheDocument();
  });

  it('invokes on click when available (无子菜单)', () => {
    const onInvoke = vi.fn();
    render(<MenuItem item={item()} active={false} onActivate={vi.fn()} onInvoke={onInvoke} onHoverIntent={vi.fn()} />);
    screen.getByRole('menuitem').click();
    expect(onInvoke).toHaveBeenCalledTimes(1);
  });

  // ─────────────────────────── T15 补齐：C-06 / A-04 ───────────────────────────

  it('C-06: 快捷键用 <kbd> 呈现并暴露 aria-keyshortcuts', () => {
    render(<MenuItem item={item({ shortcut: 'Ctrl+C' })} active={false} onActivate={vi.fn()} onInvoke={vi.fn()} onHoverIntent={vi.fn()} />);
    const el = screen.getByRole('menuitem');
    expect(el).toHaveAttribute('aria-keyshortcuts', 'Ctrl+C');
    expect(screen.getByText('Ctrl+C').tagName).toBe('KBD');
  });

  it('A-04: 子菜单开合时父项 aria-expanded 随之变化', () => {
    const child: MenuItemModel = { id: 'tone.concise' as MenuItemModel['id'], label: '精炼', available: true, hidden: false };
    const parent = item({ children: [child] });
    const { rerender } = render(
      <MenuItem item={parent} active={false} submenuOpen={false} onActivate={vi.fn()} onInvoke={vi.fn()} onHoverIntent={vi.fn()} />
    );
    expect(screen.getByRole('menuitem')).toHaveAttribute('aria-expanded', 'false');
    rerender(<MenuItem item={parent} active submenuOpen onActivate={vi.fn()} onInvoke={vi.fn()} onHoverIntent={vi.fn()} />);
    expect(screen.getByRole('menuitem')).toHaveAttribute('aria-expanded', 'true');
  });

  // ─────────────────────────── W22：推荐标记与耗时档位 ───────────────────────────

  it('W22: 推荐项显示「推荐」标记，耗时只显示短/中/长', () => {
    render(
      <MenuItem
        item={item({ label: '改语气', recommended: true, cost: 'medium' })}
        active={false}
        onActivate={vi.fn()}
        onInvoke={vi.fn()}
        onHoverIntent={vi.fn()}
      />
    );
    expect(screen.getByRole('menuitem')).toHaveTextContent('改语气');
    expect(screen.getByLabelText('推荐')).toHaveTextContent('推荐');
    expect(screen.getByLabelText('预计耗时中')).toHaveTextContent('中');
    // 不暴露秒数：菜单项内不出现 ms / 秒 文案
    expect(screen.getByRole('menuitem')).not.toHaveTextContent(/ms|秒/);
  });

  it('W22: 非推荐项不显示标记，无耗时也不渲染档位', () => {
    render(<MenuItem item={item()} active={false} onActivate={vi.fn()} onInvoke={vi.fn()} onHoverIntent={vi.fn()} />);
    expect(screen.queryByLabelText('推荐')).toBeNull();
    expect(screen.queryByLabelText(/预计耗时/)).toBeNull();
  });
});
