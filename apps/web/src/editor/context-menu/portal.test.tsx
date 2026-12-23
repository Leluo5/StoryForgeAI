import { act, render, screen, fireEvent } from '@testing-library/react';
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

  // ───────────── T15 补齐：C-07~C-11 / C-14 / C-16 / C-18 / C-19 / A-05 ─────────────

  it('C-07/C-08: 鼠标悬停 299ms 不展开，300ms 展开且不抢焦点', () => {
    vi.useFakeTimers();
    try {
      renderPortal();
      const bold = screen.getByRole('menuitem', { name: /加粗/ });
      bold.focus();
      fireEvent.mouseEnter(bold);
      act(() => {
        vi.advanceTimersByTime(299);
      });
      expect(screen.queryByRole('menuitem', { name: /精炼/ })).toBeNull();
      act(() => {
        vi.advanceTimersByTime(1);
      });
      expect(screen.getByRole('menuitem', { name: /精炼/ })).toBeInTheDocument();
      // 鼠标态：焦点不自动进入子菜单
      expect(screen.getByRole('menuitem', { name: /精炼/ })).not.toHaveFocus();
      expect(bold).toHaveFocus();
    } finally {
      vi.useRealTimers();
    }
  });

  it('C-09: 键盘 → 立即展开子菜单并聚焦首项', async () => {
    const user = userEvent.setup();
    renderPortal();
    screen.getByRole('menuitem', { name: /复制/ }).focus();
    await user.keyboard('{ArrowDown}{ArrowDown}');
    expect(screen.getByRole('menuitem', { name: /加粗/ })).toHaveFocus();
    await user.keyboard('{ArrowRight}');
    expect(screen.getByRole('menuitem', { name: /精炼/ })).toHaveFocus();
  });

  it('C-10: 子菜单内按 ← 关闭子菜单并把焦点还给父项', async () => {
    const user = userEvent.setup();
    renderPortal();
    screen.getByRole('menuitem', { name: /复制/ }).focus();
    await user.keyboard('{ArrowDown}{ArrowDown}{ArrowRight}');
    expect(screen.getByRole('menuitem', { name: /精炼/ })).toHaveFocus();
    await user.keyboard('{ArrowLeft}');
    expect(screen.queryByRole('menuitem', { name: /精炼/ })).toBeNull();
    expect(screen.getByRole('menuitem', { name: /加粗/ })).toHaveFocus();
  });

  it('C-11: 子菜单内按 Esc 只收起子菜单，一级菜单仍在', async () => {
    const user = userEvent.setup();
    renderPortal();
    screen.getByRole('menuitem', { name: /复制/ }).focus();
    await user.keyboard('{ArrowDown}{ArrowDown}{ArrowRight}');
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('menuitem', { name: /精炼/ })).toBeNull();
    expect(screen.getByRole('menuitem', { name: /复制/ })).toBeInTheDocument();
  });

  it("C-14: 菜单外 pointerdown 以 reason='outside' 关闭", () => {
    const { onClose } = renderPortal();
    fireEvent.mouseDown(document.body);
    expect(onClose).toHaveBeenCalledWith('outside');
  });

  it("C-16: 滚动以 reason='scroll' 关闭且不执行动作", () => {
    const { onClose, onInvoke } = renderPortal();
    fireEvent.scroll(document);
    expect(onClose).toHaveBeenCalledWith('scroll');
    expect(onInvoke).not.toHaveBeenCalled();
  });

  it("C-18: Tab 以 reason='tab' 关闭", async () => {
    const user = userEvent.setup();
    const { onClose } = renderPortal();
    screen.getByRole('menuitem', { name: /复制/ }).focus();
    await user.keyboard('{Tab}');
    expect(onClose).toHaveBeenCalledWith('tab');
  });

  it('C-19: 执行动作只回调一次并自动关闭、归还焦点', () => {
    const { onInvoke, onClose, onRestoreFocus } = renderPortal();
    fireEvent.click(screen.getByRole('menuitem', { name: /复制/ }));
    expect(onInvoke).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(onRestoreFocus).toHaveBeenCalledTimes(1);
  });

  it('A-05: 动作结果经 aria-live=polite 播报', () => {
    renderPortal();
    fireEvent.click(screen.getByRole('menuitem', { name: /复制/ }));
    const status = screen.getByRole('status');
    expect(status).toHaveAttribute('aria-live', 'polite');
    expect(status).toHaveTextContent('已执行：复制');
  });
});

// ───────────── W22 D-2=C：实体子菜单「搜索优先」接入 ─────────────

/** 60 个角色：第 6 名起只能通过菜单内搜索定位 */
function characterGroups(): { groups: MenuGroupModel[]; entries: { id: string; name: string }[] } {
  const entries = Array.from({ length: 60 }, (_, index) => ({
    id: crypto.randomUUID(),
    name: `角色${String(index + 1).padStart(2, '0')}`
  }));
  const children: MenuItemModel[] = [
    {
      id: 'character.search' as MenuItemModel['id'],
      label: '搜索角色…',
      available: true,
      hidden: false,
      search: {
        label: '搜索角色',
        emptyLabel: '未找到匹配角色',
        parentId: 'character.card',
        options: entries.map((entry) => ({ id: entry.id, label: entry.name, keywords: [entry.name] }))
      }
    },
    ...entries.slice(0, 5).map((entry) => ({
      id: `character.card:${entry.id}` as MenuItemModel['id'],
      label: entry.name,
      available: true,
      hidden: false,
      parentId: 'character.card' as const,
      entityId: entry.id
    }))
  ];
  return {
    entries,
    groups: [
      {
        id: 'knowledge',
        label: '知识与角色',
        items: [item('character.card', '打开角色卡：角色01', { children })]
      }
    ]
  };
}

describe('D-2=C 实体子菜单搜索优先（Portal 接入）', () => {
  it('子菜单首项进入搜索面板：不执行命令也不关闭菜单', async () => {
    const user = userEvent.setup();
    const { groups: searchGroups } = characterGroups();
    const { onInvoke, onClose } = renderPortal({ groups: searchGroups });

    screen.getByRole('menuitem', { name: /打开角色卡/ }).focus();
    await user.keyboard('{ArrowRight}');
    const searchEntry = screen.getByRole('menuitem', { name: /搜索角色…/ });
    expect(searchEntry).toHaveFocus();

    await user.keyboard('{Enter}');
    const input = screen.getByRole('searchbox', { name: '搜索角色' });
    expect(input).toHaveFocus();
    expect(screen.getAllByRole('option')).toHaveLength(60);
    expect(onInvoke).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
  });

  it('搜索过滤后回车：以 entityId 打开第 6 名以后的角色并关闭菜单', async () => {
    const user = userEvent.setup();
    const { groups: searchGroups, entries } = characterGroups();
    const { onInvoke, onClose } = renderPortal({ groups: searchGroups });

    screen.getByRole('menuitem', { name: /打开角色卡/ }).focus();
    await user.keyboard('{ArrowRight}');
    await user.keyboard('{Enter}');
    await user.type(screen.getByRole('searchbox', { name: '搜索角色' }), '角色57');
    await user.keyboard('{Enter}');

    expect(onInvoke).toHaveBeenCalledTimes(1);
    expect(onInvoke).toHaveBeenCalledWith(
      expect.objectContaining({ parentId: 'character.card', entityId: entries[56]!.id, label: '角色57' })
    );
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('搜索无命中：空态可读，Esc 返回候选列表且菜单不关闭', async () => {
    const user = userEvent.setup();
    const { groups: searchGroups } = characterGroups();
    const { onClose } = renderPortal({ groups: searchGroups });

    screen.getByRole('menuitem', { name: /打开角色卡/ }).focus();
    await user.keyboard('{ArrowRight}');
    await user.keyboard('{Enter}');
    await user.type(screen.getByRole('searchbox', { name: '搜索角色' }), '查无此人');
    expect(screen.getByText('未找到匹配角色')).toBeInTheDocument();

    await user.keyboard('{Escape}');
    expect(screen.queryByRole('searchbox')).toBeNull();
    expect(screen.getByRole('menuitem', { name: /搜索角色…/ })).toHaveFocus();
    expect(onClose).not.toHaveBeenCalled();
  });
});
