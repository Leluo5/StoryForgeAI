import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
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
    expect(container.querySelector('.status-goal-fill')).toHaveStyle({ transform: 'scaleX(0.5)' });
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

describe('EditorStatusBar（T06 装饰级别与手动控制）', () => {
  it('无 decorationTier props 时不渲染装饰控制区（回归）', () => {
    const { container } = render(<EditorStatusBar chars={100} todayChars={0} />);
    expect(container.querySelector('.status-decoration')).toBeNull();
    expect(container.querySelector('.status-decoration-btn')).toBeNull();
  });

  it.each([
    ['L0', '完整'],
    ['L1', '轻降'],
    ['L2', '重降'],
    ['L3', '性能模式']
  ] as const)('渲染 %s 档徽标文案「%s」', (tier, label) => {
    render(<EditorStatusBar chars={100} todayChars={0} decorationTier={tier} />);
    expect(screen.getByText(label)).toBeTruthy();
  });

  it('L3 提示「评论标记已隐藏」', () => {
    render(<EditorStatusBar chars={100} todayChars={0} decorationTier="L3" />);
    expect(screen.getByText('评论标记已隐藏')).toBeTruthy();
  });

  it('L0 不显示隐藏提示', () => {
    const { container } = render(<EditorStatusBar chars={100} todayChars={0} decorationTier="L0" />);
    expect(container.querySelector('.status-decoration-hint')).toBeNull();
  });

  it('恢复装饰按钮触发 onRestoreDecorations', () => {
    const onRestore = vi.fn();
    render(<EditorStatusBar chars={100} todayChars={0} decorationTier="L2" onRestoreDecorations={onRestore} />);
    fireEvent.click(screen.getByRole('button', { name: '手动恢复装饰' }));
    expect(onRestore).toHaveBeenCalledTimes(1);
  });

  it('性能模式按钮触发 onTogglePerformanceMode，L3 时文案切换为退出', () => {
    const onToggle = vi.fn();
    const { rerender } = render(
      <EditorStatusBar chars={100} todayChars={0} decorationTier="L1" onTogglePerformanceMode={onToggle} />
    );
    expect(screen.getByRole('button', { name: '开启性能模式' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '开启性能模式' }));
    expect(onToggle).toHaveBeenCalledTimes(1);
    rerender(
      <EditorStatusBar chars={100} todayChars={0} decorationTier="L3" onTogglePerformanceMode={onToggle} />
    );
    expect(screen.getByRole('button', { name: '退出性能模式' })).toBeTruthy();
  });

  it('装饰级别变化用 aria-live=polite 容器承载', () => {
    const { container } = render(<EditorStatusBar chars={100} todayChars={0} decorationTier="L2" />);
    const live = container.querySelector('.status-decoration');
    expect(live?.getAttribute('role')).toBe('status');
    expect(live?.getAttribute('aria-live')).toBe('polite');
  });

  it('自动降级时一次性提示，不重复', async () => {
    const toasts: string[] = [];
    const unsub = subscribeToast((msg) => { if (msg) toasts.push(msg.text); });
    const { rerender } = render(<EditorStatusBar chars={100} todayChars={0} decorationTier="L1" />);
    // 首帧 L1 → 提示一次
    await waitFor(() => expect(toasts).toHaveLength(1));
    expect(toasts[0]).toContain('轻降级');
    // 仍 L1 → 不重复
    rerender(<EditorStatusBar chars={100} todayChars={0} decorationTier="L1" />);
    await waitFor(() => expect(toasts).toHaveLength(1));
    // 升 L2 → 又提示一次（档位变化）
    rerender(<EditorStatusBar chars={100} todayChars={0} decorationTier="L2" />);
    await waitFor(() => expect(toasts).toHaveLength(2));
    expect(toasts[1]).toContain('重降级');
    unsub();
  });

  it('手动回 L0 后再次降级可重新提示', async () => {
    const toasts: string[] = [];
    const unsub = subscribeToast((msg) => { if (msg) toasts.push(msg.text); });
    const { rerender } = render(<EditorStatusBar chars={100} todayChars={0} decorationTier="L1" />);
    await waitFor(() => expect(toasts).toHaveLength(1));
    // 回 L0（复位）
    rerender(<EditorStatusBar chars={100} todayChars={0} decorationTier="L0" />);
    // 再降 L1 → 再次提示
    rerender(<EditorStatusBar chars={100} todayChars={0} decorationTier="L1" />);
    await waitFor(() => expect(toasts).toHaveLength(2));
    unsub();
  });
});
