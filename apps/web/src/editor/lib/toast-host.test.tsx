import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { ToastHost } from './toast-host';
import { dismissToast, showToast } from './toast';

// ToastHost 接线：订阅 lib/toast 消息流并渲染（§3.7 反馈 + §3.13 唯一性）。
beforeEach(() => {
  dismissToast();
});

afterEach(() => {
  dismissToast();
});

describe('ToastHost', () => {
  it('显示命令层 Toast 文案', () => {
    render(<ToastHost />);
    act(() => showToast('已添加待办'));
    expect(screen.getByRole('status')).toHaveTextContent('已添加待办');
  });

  it('常驻消息（durationMs=0）提供「重试」并执行回调', () => {
    const onUndo = vi.fn();
    render(<ToastHost />);
    act(() => showToast('添加待办失败', { durationMs: 0, onUndo }));
    const retry = screen.getByRole('button', { name: '重试' });
    fireEvent.click(retry);
    expect(onUndo).toHaveBeenCalledTimes(1);
    // 执行后关闭，不残留旧条
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('可撤销消息提供「撤销」', () => {
    const onUndo = vi.fn();
    render(<ToastHost />);
    act(() => showToast('已添加待办', { durationMs: 3000, onUndo }));
    fireEvent.click(screen.getByRole('button', { name: '撤销' }));
    expect(onUndo).toHaveBeenCalledTimes(1);
  });

  it('关闭按钮可手动消除', () => {
    render(<ToastHost />);
    act(() => showToast('提示'));
    fireEvent.click(screen.getByRole('button', { name: '关闭提示' }));
    expect(screen.queryByRole('status')).toBeNull();
  });
});
