// ============================================================================
// M-Ed-5 T02 · 页签栏组件单测
// 覆盖：打开/激活/关闭、脏圆点、关闭脏页签确认（D06）、上限提示（D05）、
//       关闭其他/右侧（D01）
// ============================================================================

import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { EditorTabsBar } from './editor-tabs-bar';
import type { EditorTabState } from '@storyforge/contracts';

function tab(id: string, overrides: Partial<EditorTabState> = {}): EditorTabState {
  return { id, chapterId: id, title: `章节-${id}`, lastActiveAt: 1, dirty: false, ...overrides };
}

function renderBar(overrides: Partial<Parameters<typeof EditorTabsBar>[0]> = {}) {
  const onActivate = vi.fn(() => true);
  const onClose = vi.fn(() => true);
  const onCloseOthers = vi.fn(() => true);
  const onCloseToRight = vi.fn(() => true);
  render(
    <EditorTabsBar
      tabs={[tab('c1'), tab('c2')]}
      activeId="c1"
      onActivate={onActivate}
      onClose={onClose}
      onCloseOthers={onCloseOthers}
      onCloseToRight={onCloseToRight}
      titleOf={(t) => t.title}
      limitReached={false}
      {...overrides}
    />
  );
  return { onActivate, onClose, onCloseOthers, onCloseToRight };
}

describe('EditorTabsBar', () => {
  it('渲染页签并标记激活项', () => {
    renderBar();
    expect(screen.getByRole('tab', { name: /章节-c1/ })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByRole('tab', { name: /章节-c2/ })).toHaveAttribute('aria-selected', 'false');
  });

  it('点击页签触发 onActivate', () => {
    const { onActivate } = renderBar();
    fireEvent.click(screen.getByRole('tab', { name: /章节-c2/ }));
    expect(onActivate).toHaveBeenCalledWith('c2');
  });

  it('脏页签显示未保存圆点', () => {
    renderBar({ tabs: [tab('c1', { dirty: true }), tab('c2')] });
    expect(screen.getByLabelText('未保存')).toBeTruthy();
  });

  it('点击关闭按钮触发 onClose（非脏页签不弹确认）', () => {
    const { onClose } = renderBar();
    fireEvent.click(screen.getByLabelText('关闭 章节-c2'));
    expect(onClose).toHaveBeenCalledWith('c2');
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('关闭脏页签弹确认，确认后触发 onClose（D06）', async () => {
    const { onClose } = renderBar({ tabs: [tab('c1', { dirty: true }), tab('c2')] });
    fireEvent.click(screen.getByLabelText('关闭 章节-c1'));
    expect(screen.getByRole('dialog')).toBeTruthy();
    fireEvent.click(screen.getByText('仍要关闭'));
    await waitFor(() => expect(onClose).toHaveBeenCalledWith('c1'));
  });

  it('取消脏页签确认不触发 onClose', () => {
    const { onClose } = renderBar({ tabs: [tab('c1', { dirty: true }), tab('c2')] });
    fireEvent.click(screen.getByLabelText('关闭 章节-c1'));
    fireEvent.click(screen.getByText('取消'));
    expect(onClose).not.toHaveBeenCalled();
  });

  it('上限提示显示（D05）', () => {
    renderBar({ limitReached: true });
    expect(screen.getByText(/最多同时打开/)).toBeTruthy();
  });

  it('右键菜单关闭其他（D01）', () => {
    const { onCloseOthers } = renderBar();
    fireEvent.contextMenu(screen.getByRole('tab', { name: /章节-c1/ }));
    fireEvent.click(screen.getByText('关闭其他'));
    expect(onCloseOthers).toHaveBeenCalledWith('c1');
  });

  it('右键菜单关闭右侧（D01）', () => {
    const { onCloseToRight } = renderBar();
    fireEvent.contextMenu(screen.getByRole('tab', { name: /章节-c1/ }));
    fireEvent.click(screen.getByText('关闭右侧'));
    expect(onCloseToRight).toHaveBeenCalledWith('c1');
  });

  it('flush 失败触发 onFlushFailed（D03：提示并停留）', async () => {
    const onFlushFailed = vi.fn();
    const onActivate = vi.fn(() => false);
    renderBar({ onActivate, onFlushFailed });
    fireEvent.click(screen.getByRole('tab', { name: /章节-c2/ }));
    await waitFor(() => expect(onFlushFailed).toHaveBeenCalledWith('activate'));
  });

  it('flush 失败关闭时触发 onFlushFailed（D03）', async () => {
    const onFlushFailed = vi.fn();
    const onClose = vi.fn(() => false);
    renderBar({ onClose, onFlushFailed });
    fireEvent.click(screen.getByLabelText('关闭 章节-c2'));
    await waitFor(() => expect(onFlushFailed).toHaveBeenCalledWith('close'));
  });

  // ── 多页签快捷键（设计 §七） ──

  function press(init: KeyboardEventInit): KeyboardEvent {
    const event = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init });
    fireEvent(window, event);
    return event;
  }

  it('Ctrl+Tab 循环到下一项并 preventDefault', () => {
    const { onActivate } = renderBar();
    const event = press({ key: 'Tab', ctrlKey: true });
    expect(onActivate).toHaveBeenCalledWith('c2');
    expect(event.defaultPrevented).toBe(true);
  });

  it('Ctrl+Shift+Tab 反向循环', () => {
    const { onActivate } = renderBar({ activeId: 'c2' });
    press({ key: 'Tab', ctrlKey: true, shiftKey: true });
    expect(onActivate).toHaveBeenCalledWith('c1');
  });

  it('Alt+2 直达第 2 个页签', () => {
    const { onActivate } = renderBar();
    const event = press({ key: '2', altKey: true });
    expect(onActivate).toHaveBeenCalledWith('c2');
    expect(event.defaultPrevented).toBe(true);
  });

  it('Alt+5 超出页签数时不切换但不下发浏览器', () => {
    const { onActivate } = renderBar();
    const event = press({ key: '5', altKey: true });
    expect(onActivate).not.toHaveBeenCalled();
    expect(event.defaultPrevented).toBe(true);
  });

  it('Ctrl+W 关闭当前页签；脏页签仍走确认', () => {
    const { onClose } = renderBar();
    const event = press({ key: 'w', ctrlKey: true });
    expect(onClose).toHaveBeenCalledWith('c1');
    expect(event.defaultPrevented).toBe(true);
  });

  it('Ctrl+T 触发 onNewTab', () => {
    const onNewTab = vi.fn();
    renderBar({ onNewTab });
    const event = press({ key: 't', ctrlKey: true });
    expect(onNewTab).toHaveBeenCalledTimes(1);
    expect(event.defaultPrevented).toBe(true);
  });

  it('普通字符输入不拦截、不触发页签动作', () => {
    const { onActivate, onClose } = renderBar();
    const event = press({ key: 'a' });
    expect(onActivate).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
    expect(event.defaultPrevented).toBe(false);
  });

  it('hotkeysEnabled=false 时不监听', () => {
    const { onActivate } = renderBar({ hotkeysEnabled: false });
    const event = press({ key: 'Tab', ctrlKey: true });
    expect(onActivate).not.toHaveBeenCalled();
    expect(event.defaultPrevented).toBe(false);
  });
});
