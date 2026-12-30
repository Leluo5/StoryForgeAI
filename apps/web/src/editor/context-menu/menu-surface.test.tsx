import { render, screen, fireEvent } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { MenuSurface } from './menu-surface';
import type { MenuGroupModel, MenuItemModel } from '../types';

function item(id: string, label: string, opts: Partial<MenuItemModel> = {}): MenuItemModel {
  return { id: id as MenuItemModel['id'], label, available: true, hidden: false, ...opts };
}

const groups: MenuGroupModel[] = [
  { id: 'annotate', label: '注释', items: [item('comment.add', '添加评论'), item('todo.add', '添加待办')] },
  {
    id: 'edit',
    label: '编辑',
    items: [
      item('edit.copy', '复制', { shortcut: 'Ctrl+C' }),
      item('edit.paste', '粘贴', { available: false, reason: '当前标签只读' }),
      item('edit.bold', '加粗', { children: [item('edit.bold2', '加粗二级')] }),
    ],
  },
];

function renderMenu(overrides: Partial<Parameters<typeof MenuSurface>[0]> = {}) {
  const onClose = vi.fn();
  const onInvoke = vi.fn();
  const onOpenSubmenu = vi.fn();
  const onCloseSubmenu = vi.fn();
  const onQueryChange = vi.fn();
  const props = {
    groups,
    searchActive: false,
    query: '',
    onQueryChange,
    onClose,
    onInvoke,
    onOpenSubmenu,
    onCloseSubmenu,
    hasSubmenuOpen: false,
    ...overrides,
  };
  render(<MenuSurface {...props} />);
  return { onClose, onInvoke, onOpenSubmenu, onCloseSubmenu, onQueryChange };
}

describe('MenuSurface', () => {
  it('renders all groups with titles and items (D01 五组结构)', () => {
    renderMenu();
    expect(screen.getByRole('menu')).toBeInTheDocument();
    expect(screen.getByRole('group', { name: '注释' })).toBeInTheDocument();
    expect(screen.getByRole('group', { name: '编辑' })).toBeInTheDocument();
    expect(screen.getByRole('menuitem', { name: /添加评论/ })).toBeInTheDocument();
    expect(screen.getByRole('menuitem', { name: /复制/ })).toBeInTheDocument();
  });

  it('moves focus cyclically with ArrowDown / ArrowUp (roving tabindex §3.3)', async () => {
    const user = userEvent.setup();
    renderMenu();
    const first = screen.getByRole('menuitem', { name: /添加评论/ });
    first.focus();
    await user.keyboard('{ArrowDown}');
    expect(screen.getByRole('menuitem', { name: /添加待办/ })).toHaveFocus();
    await user.keyboard('{ArrowDown}');
    expect(screen.getByRole('menuitem', { name: /复制/ })).toHaveFocus();
    // 从「复制」(index 2) 按 2 次 ArrowUp 回「添加评论」(0)，再 1 次 wrap 到末项「加粗」(4)
    await user.keyboard('{ArrowUp}{ArrowUp}');
    expect(screen.getByRole('menuitem', { name: /添加评论/ })).toHaveFocus();
    await user.keyboard('{ArrowUp}');
    expect(screen.getByRole('menuitem', { name: /加粗/ })).toHaveFocus();
  });

  it('jumps to first / last with Home / End (§3.3)', async () => {
    const user = userEvent.setup();
    renderMenu();
    screen.getByRole('menuitem', { name: /添加评论/ }).focus();
    await user.keyboard('{End}');
    expect(screen.getByRole('menuitem', { name: /加粗/ })).toHaveFocus();
    await user.keyboard('{Home}');
    expect(screen.getByRole('menuitem', { name: /添加评论/ })).toHaveFocus();
  });

  it('stops on disabled items but does not invoke them (§3.3 禁用项参与遍历)', async () => {
    const user = userEvent.setup();
    const { onInvoke } = renderMenu();
    screen.getByRole('menuitem', { name: /添加评论/ }).focus();
    await user.keyboard('{ArrowDown}');
    await user.keyboard('{ArrowDown}');
    await user.keyboard('{ArrowDown}');
    const disabled = screen.getByRole('menuitem', { name: /粘贴/ });
    expect(disabled).toHaveFocus();
    expect(disabled).toHaveAttribute('aria-disabled', 'true');
    await user.keyboard('{Enter}');
    expect(onInvoke).not.toHaveBeenCalled();
  });

  it('invokes the active item with Enter (§3.3)', async () => {
    const user = userEvent.setup();
    const { onInvoke } = renderMenu();
    // 导航到「复制」(index 2)：从「添加评论」按 2 次 ArrowDown
    screen.getByRole('menuitem', { name: /添加评论/ }).focus();
    await user.keyboard('{ArrowDown}{ArrowDown}');
    await user.keyboard('{Enter}');
    expect(onInvoke).toHaveBeenCalledWith(expect.objectContaining({ id: 'edit.copy' }));
  });

  it('closes on Escape and on Tab (§3.3 / §3.4)', async () => {
    const user = userEvent.setup();
    const { onClose } = renderMenu();
    screen.getByRole('menuitem', { name: /添加评论/ }).focus();
    await user.keyboard('{Escape}');
    expect(onClose).toHaveBeenCalledTimes(1);
    await user.keyboard('{Tab}');
    expect(onClose).toHaveBeenCalledTimes(2);
  });

  it('opens a submenu with ArrowRight and closes it with ArrowLeft (§3.3)', async () => {
    const user = userEvent.setup();
    const { onOpenSubmenu, onCloseSubmenu } = renderMenu({ hasSubmenuOpen: true });
    // 导航到「加粗」(index 4)：从「添加评论」按 4 次 ArrowDown
    screen.getByRole('menuitem', { name: /添加评论/ }).focus();
    await user.keyboard('{ArrowDown}{ArrowDown}{ArrowDown}{ArrowDown}');
    await user.keyboard('{ArrowRight}');
    expect(onOpenSubmenu).toHaveBeenCalledWith(expect.objectContaining({ id: 'edit.bold' }));
    await user.keyboard('{ArrowLeft}');
    expect(onCloseSubmenu).toHaveBeenCalledTimes(1);
  });

  it('enters search mode on printable characters and filters (D27 菜单内搜索)', async () => {
    const user = userEvent.setup();
    const { onQueryChange } = renderMenu();
    screen.getByRole('menuitem', { name: /添加评论/ }).focus();
    await user.keyboard('复');
    expect(onQueryChange).toHaveBeenCalledWith('复');
    // 防回归（BUG-2026-1230-05）：keydown 未 preventDefault 时，同一字符会插入到
    // 随后聚焦的搜索框再触发一次 onChange，query 双写（'复' → '复复'）
    expect(onQueryChange).toHaveBeenCalledTimes(1);
  });

  it('does not trigger search on modifier-key shortcuts (D27 IME/修饰键排除)', async () => {
    const user = userEvent.setup();
    const { onQueryChange } = renderMenu();
    screen.getByRole('menuitem', { name: /添加评论/ }).focus();
    await user.keyboard('{Control>}c{/Control}');
    expect(onQueryChange).not.toHaveBeenCalled();
  });

  it('shows a searchbox and filters when searchActive is true (D27)', () => {
    const searchGroups: MenuGroupModel[] = [
      { id: 'edit', label: '编辑', items: [item('edit.copy', '复制'), item('edit.paste', '粘贴')] },
    ];
    renderMenu({ groups: searchGroups, searchActive: true, query: '复' });
    const box = screen.getByRole('searchbox');
    expect(box).toBeInTheDocument();
    expect(box).toHaveValue('复');
    // 过滤后只剩「复制」
    expect(screen.queryByRole('menuitem', { name: /复制/ })).toBeInTheDocument();
    expect(screen.queryByRole('menuitem', { name: /粘贴/ })).not.toBeInTheDocument();
  });

  it('hides groups with no visible items after filtering (D27 空组隐藏)', () => {
    const searchGroups: MenuGroupModel[] = [
      { id: 'annotate', label: '注释', items: [item('comment.add', '添加评论')] },
      { id: 'edit', label: '编辑', items: [item('edit.copy', '复制')] },
    ];
    renderMenu({ groups: searchGroups, searchActive: true, query: '复制' });
    expect(screen.queryByRole('group', { name: '注释' })).not.toBeInTheDocument();
    expect(screen.getByRole('group', { name: '编辑' })).toBeInTheDocument();
  });

  // W22 §5.1：搜索无匹配时提示「无匹配，回车执行首项」，回车回退执行首个可用项
  it('W22: 搜索无匹配时提示并回车执行首项', async () => {
    const user = userEvent.setup();
    const onInvoke = vi.fn();
    const searchGroups: MenuGroupModel[] = [
      { id: 'edit', label: '编辑', items: [item('edit.copy', '复制'), item('edit.paste', '粘贴')] },
    ];
    renderMenu({ groups: searchGroups, searchActive: true, query: '不存在', onInvoke });
    expect(screen.getByRole('status')).toHaveTextContent('无匹配，回车执行首项');
    await user.keyboard('{Enter}');
    expect(onInvoke).toHaveBeenCalledWith(expect.objectContaining({ id: 'edit.copy' }));
  });

  // ─────────────── T15 补齐：C-01 / C-02 / C-05 / C-12 / A-01 ───────────────

  it('C-01/A-01: 组间渲染 role="separator"，数量为渲染组数 - 1，且无 AI 组', () => {
    renderMenu();
    const separators = screen.getAllByRole('separator');
    expect(separators).toHaveLength(1); // 两个渲染组 → 1 个分隔符
    expect(screen.queryByRole('group', { name: 'AI' })).not.toBeInTheDocument();
  });

  it('C-02: 打开时首个可用项 tabindex=0 并获得焦点，其余为 -1', () => {
    const disabledFirst: MenuGroupModel[] = [
      {
        id: 'annotate',
        label: '注释',
        items: [
          item('comment.add', '添加评论', { available: false, reason: '当前标签只读' }),
          item('todo.add', '添加待办'),
        ],
      },
    ];
    renderMenu({ groups: disabledFirst });
    const first = screen.getByRole('menuitem', { name: /添加评论/ });
    const second = screen.getByRole('menuitem', { name: /添加待办/ });
    expect(second).toHaveAttribute('tabindex', '0');
    expect(second).toHaveFocus();
    expect(first).toHaveAttribute('tabindex', '-1');
  });

  it('C-05: 点击禁用项不调用 onInvoke，也不打开子菜单', () => {
    const { onInvoke, onOpenSubmenu } = renderMenu();
    fireEvent.click(screen.getByRole('menuitem', { name: /粘贴/ }));
    expect(onInvoke).not.toHaveBeenCalled();
    expect(onOpenSubmenu).not.toHaveBeenCalled();
  });

  it("C-12: 一级菜单 Esc 以 reason='esc' 关闭一次", async () => {
    const user = userEvent.setup();
    const { onClose } = renderMenu();
    screen.getByRole('menuitem', { name: /添加评论/ }).focus();
    await user.keyboard('{Escape}');
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalledWith('esc');
  });

  it('C-06/A-01: 快捷键以 <kbd> 呈现并暴露 aria-keyshortcuts', () => {
    renderMenu();
    const copy = screen.getByRole('menuitem', { name: /复制/ });
    expect(copy).toHaveAttribute('aria-keyshortcuts', 'Ctrl+C');
    expect(screen.getByText('Ctrl+C').tagName).toBe('KBD');
  });
});
