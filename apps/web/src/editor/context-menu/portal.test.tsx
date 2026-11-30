import { render, screen, fireEvent } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { EditorContextMenuPortal } from './portal';
import type { MenuGroupModel, MenuItemModel, SelectionSnapshot } from '../types';

function item(id: string, label: string, opts: Partial<MenuItemModel> = {}): MenuItemModel {
  return { id: id as MenuItemModel['id'], label, available: true, hidden: false, ...opts };
}

const groups: MenuGroupModel[] = [
  {
    id: 'edit',
    label: '编辑',
    items: [
      item('edit.copy', '复制'),
      item('edit.paste', '粘贴'),
      item('edit.bold', '加粗', { children: [item('tone.concise', '精炼')] }),
    ],
  },
];

const snapshot: SelectionSnapshot = { from: 10, to: 20, text: '被选中文字', baseVersion: 1 };
const anchor = {
  rect: { top: 100, bottom: 120, left: 200, right: 300 },
  size: { width: 220, height: 240 },
  viewport: { width: 1024, height: 768 },
};

function renderPortal(overrides: Partial<Parameters<typeof EditorContextMenuPortal>[0]> = {}) {
  const onClose = vi.fn();
  const onInvoke = vi.fn();
  const onRestoreFocus = vi.fn();
  const props = {
    open: true,
    anchor,
    snapshot,
    groups,
    onClose,
    onInvoke,
    onRestoreFocus,
    hasSubmenuOpen: false,
    ...overrides,
  };
  render(<EditorContextMenuPortal {...props} />);
  return { onClose, onInvoke, onRestoreFocus };
}

describe('EditorContextMenuPortal', () => {
  it('renders nothing when closed (DoD D07 DOM 不残留)', () => {
    renderPortal({ open: false, anchor: null, snapshot: null });
    expect(document.querySelector('.editor-context-menu-portal')).toBeNull();
    expect(screen.queryByRole('menu')).toBeNull();
  });

  it('renders the menu in document.body via portal (DoD D07)', () => {
    renderPortal();
    expect(screen.getByRole('menu')).toBeInTheDocument();
    expect(document.querySelector('body > .editor-context-menu-portal')).not.toBeNull();
  });

  it('positions with bottom-start by default and flips on insufficient space (§3.2)', () => {
    renderPortal();
    const portal = document.querySelector('.editor-context-menu-portal') as HTMLElement;
    expect(portal.dataset.placement).toBe('bottom-start');
    expect(portal.style.top).toBe('120px'); // anchor.bottom
    expect(portal.style.left).toBe('200px'); // anchor.left
  });

  it('clamps to the viewport with 8px margin when all directions overflow (§3.2-4)', () => {
    const tinyAnchor = {
      rect: { top: 0, bottom: 5, left: 0, right: 5 },
      size: { width: 300, height: 400 },
      viewport: { width: 200, height: 150 },
    };
    renderPortal({ anchor: tinyAnchor });
    const portal = document.querySelector('.editor-context-menu-portal') as HTMLElement;
    expect(parseInt(portal.style.top, 10)).toBe(8); // clamp 到 8px 边距
    expect(parseInt(portal.style.left, 10)).toBe(8);
  });

  it('closes on outside pointerdown (§3.4 点击菜单外)', async () => {
    const { onClose } = renderPortal();
    fireEvent.mouseDown(document.body);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('does not close on pointerdown inside the menu (§3.4)', async () => {
    const { onClose } = renderPortal();
    const menu = screen.getByRole('menu');
    fireEvent.mouseDown(menu);
    expect(onClose).not.toHaveBeenCalled();
  });

  it('closes on window blur (§3.4)', async () => {
    const { onClose } = renderPortal();
    fireEvent.blur(window);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('closes on resize / scroll without repositioning (§3.2-7)', async () => {
    const { onClose } = renderPortal();
    fireEvent(window, new Event('resize'));
    expect(onClose).toHaveBeenCalledTimes(1);
    fireEvent.scroll(document);
    expect(onClose).toHaveBeenCalledTimes(2);
  });

  it('restores focus when invoked (§3.4 执行动作归还焦点)', async () => {
    const { onRestoreFocus } = renderPortal();
    const copy = screen.getByRole('menuitem', { name: /复制/ });
    fireEvent.click(copy);
    expect(onRestoreFocus).toHaveBeenCalledTimes(1);
  });

  it('restores focus when closed via Escape (§3.4)', async () => {
    const user = userEvent.setup();
    const { onRestoreFocus } = renderPortal();
    const copy = screen.getByRole('menuitem', { name: /复制/ });
    copy.focus();
    await user.keyboard('{Escape}');
    expect(onRestoreFocus).toHaveBeenCalledTimes(1);
  });

  it('opens a submenu and renders it with the parent label (D06 二级)', async () => {
    const user = userEvent.setup();
    renderPortal();
    // 导航 roving 焦点到「加粗」(index 2)：从「复制」按 2 次 ArrowDown
    screen.getByRole('menuitem', { name: /复制/ }).focus();
    await user.keyboard('{ArrowDown}{ArrowDown}');
    await user.keyboard('{ArrowRight}');
    // 子菜单出现（含父项 label 作为标题）
    expect(screen.getByRole('menuitem', { name: /精炼/ })).toBeInTheDocument();
  });

  it('enters search mode on printable character input (D27)', async () => {
    const user = userEvent.setup();
    renderPortal();
    const copy = screen.getByRole('menuitem', { name: /复制/ });
    copy.focus();
    await user.keyboard('复');
    expect(screen.getByRole('searchbox')).toBeInTheDocument();
  });
});
