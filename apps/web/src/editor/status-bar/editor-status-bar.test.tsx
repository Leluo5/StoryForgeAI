import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { EditorStatusBar, GOAL_STORAGE_KEY } from './editor-status-bar';
import { dismissToast, subscribeToast } from '../lib/toast';

// ─────────────────────────── T13 底栏状态栏单测 ───────────────────────────
// 覆盖：字数/今日新增展示、目标设置/清除/持久化、进度条满格、
// 达标轻提示一次（§4.4 reached）、焦点模式精简。

beforeEach(() => {
  localStorage.clear();
  dismissToast();
});

afterEach(() => {
  dismissToast();
});

describe('EditorStatusBar（§3.11 字数/目标）', () => {
  it('显示本章字数与今日新增', () => {
    render(<EditorStatusBar chars={1234} todayChars={56} />);
    expect(screen.getByText('1,234 字')).toBeTruthy();
    expect(screen.getByText('今日 +56')).toBeTruthy();
  });

  it('未设置目标时不显示进度条', () => {
    const { container } = render(<EditorStatusBar chars={100} todayChars={0} />);
    expect(container.querySelector('.status-goal')).toBeNull();
  });

  it('设置目标后显示进度条并持久化', () => {
    const { container } = render(<EditorStatusBar chars={1500} todayChars={0} />);
    fireEvent.click(screen.getByRole('button', { name: '设置目标' }));
    const input = screen.getByLabelText('章节目标（字）') as HTMLInputElement;
    fireEvent.change(input, { target: { value: '3000' } });
    fireEvent.click(screen.getByRole('button', { name: '确定' }));
    expect(container.querySelector('.status-goal')).toBeTruthy();
    expect(localStorage.getItem(GOAL_STORAGE_KEY)).toBe('3000');
  });

  it('进度条满格（达标）时触发一次轻提示，不重复（§4.4 reached）', async () => {
    // 监听 toast
    const toasts: string[] = [];
    const unsub = subscribeToast((msg) => { if (msg) toasts.push(msg.text); });
    const { rerender } = render(<EditorStatusBar chars={100} todayChars={0} />);
    fireEvent.click(screen.getByRole('button', { name: '设置目标' }));
    fireEvent.change(screen.getByLabelText('章节目标（字）'), { target: { value: '200' } });
    fireEvent.click(screen.getByRole('button', { name: '确定' }));
    // 未达标
    expect(toasts).toHaveLength(0);
    // 达标
    rerender(<EditorStatusBar chars={200} todayChars={0} />);
    await waitFor(() => expect(toasts).toHaveLength(1));
    expect(toasts[0]).toContain('已达标');
    // 继续打字（仍达标）→ 不重复提示
    rerender(<EditorStatusBar chars={250} todayChars={0} />);
    await waitFor(() => expect(toasts).toHaveLength(1));
    unsub();
  });

  it('目标回落后再超才再次提示', async () => {
    const toasts: string[] = [];
    const unsub = subscribeToast((msg) => { if (msg) toasts.push(msg.text); });
    const { rerender } = render(<EditorStatusBar chars={100} todayChars={0} />);
    fireEvent.click(screen.getByRole('button', { name: '设置目标' }));
    fireEvent.change(screen.getByLabelText('章节目标（字）'), { target: { value: '200' } });
    fireEvent.click(screen.getByRole('button', { name: '确定' }));
    rerender(<EditorStatusBar chars={200} todayChars={0} />);
    await waitFor(() => expect(toasts).toHaveLength(1));
    // 回落
    rerender(<EditorStatusBar chars={150} todayChars={0} />);
    // 再超
    rerender(<EditorStatusBar chars={210} todayChars={0} />);
    await waitFor(() => expect(toasts).toHaveLength(2));
    unsub();
  });

  it('清除目标后不再显示进度条', () => {
    const { container } = render(<EditorStatusBar chars={1500} todayChars={0} />);
    fireEvent.click(screen.getByRole('button', { name: '设置目标' }));
    fireEvent.change(screen.getByLabelText('章节目标（字）'), { target: { value: '3000' } });
    fireEvent.click(screen.getByRole('button', { name: '确定' }));
    expect(container.querySelector('.status-goal')).toBeTruthy();
    // 重新打开 → 清除
    fireEvent.click(screen.getByRole('button', { name: '设置目标' }));
    fireEvent.click(screen.getByRole('button', { name: '清除' }));
    expect(container.querySelector('.status-goal')).toBeNull();
    expect(localStorage.getItem(GOAL_STORAGE_KEY)).toBeNull();
  });

  it('焦点模式加 is-focus class（§3.10 精简）', () => {
    const { container } = render(<EditorStatusBar chars={100} todayChars={0} isFocus />);
    expect(container.querySelector('.editor-status-bar')?.className).toContain('is-focus');
  });

  it('显示保存状态', () => {
    render(<EditorStatusBar chars={100} todayChars={0} saveStatus="已保存" />);
    expect(screen.getByText('已保存')).toBeTruthy();
  });
});
