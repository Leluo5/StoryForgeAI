import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import {
  useToolbarCollapse,
  TOOLBAR_STORAGE_KEY,
} from './use-toolbar-collapse';

// ─────────────────────────── T14 工具栏折叠 hook 单测 ───────────────────────────
// 覆盖 §3.10：默认展开、手动折叠写偏好、焦点自动折叠不写偏好、退出恢复偏好、
// 焦点内手动切换仍不写偏好（§4.5 FSM focusModeExit 恢复用户偏好）。

beforeEach(() => {
  localStorage.clear();
});

describe('useToolbarCollapse（§3.10 折叠 + §4.5 FSM）', () => {
  it('默认展开（无偏好）', () => {
    const { result } = renderHook(() => useToolbarCollapse({ isFocus: false }));
    expect(result.current.effectiveCollapsed).toBe(false);
    expect(result.current.prefCollapsed).toBe(false);
  });

  it('读取已有折叠偏好（localStorage=1）', () => {
    localStorage.setItem(TOOLBAR_STORAGE_KEY, '1');
    const { result } = renderHook(() => useToolbarCollapse({ isFocus: false }));
    expect(result.current.effectiveCollapsed).toBe(true);
    expect(result.current.prefCollapsed).toBe(true);
  });

  it('非焦点手动折叠：写回偏好（§3.10 记忆）', () => {
    const { result } = renderHook(() => useToolbarCollapse({ isFocus: false }));
    act(() => { result.current.toggleCollapse(); });
    expect(result.current.effectiveCollapsed).toBe(true);
    expect(result.current.prefCollapsed).toBe(true);
    expect(localStorage.getItem(TOOLBAR_STORAGE_KEY)).toBe('1');
    // 再切回展开：偏好清除
    act(() => { result.current.toggleCollapse(); });
    expect(result.current.effectiveCollapsed).toBe(false);
    expect(localStorage.getItem(TOOLBAR_STORAGE_KEY)).toBeNull();
  });

  it('进入焦点：强制折叠但不写偏好（§3.10 不写回用户偏好）', () => {
    const { result, rerender } = renderHook(
      ({ isFocus }: { isFocus: boolean }) => useToolbarCollapse({ isFocus }),
      { initialProps: { isFocus: false } }
    );
    expect(result.current.effectiveCollapsed).toBe(false);
    // 进入焦点
    rerender({ isFocus: true });
    expect(result.current.effectiveCollapsed).toBe(true);
    // 偏好未被写入（不写回用户偏好）
    expect(localStorage.getItem(TOOLBAR_STORAGE_KEY)).toBeNull();
    expect(result.current.prefCollapsed).toBe(false);
  });

  it('退出焦点：恢复用户偏好（§4.5 focusModeExit → 偏好）', () => {
    // 用户偏好在进入焦点前已设为折叠
    localStorage.setItem(TOOLBAR_STORAGE_KEY, '1');
    const { result, rerender } = renderHook(
      ({ isFocus }: { isFocus: boolean }) => useToolbarCollapse({ isFocus }),
      { initialProps: { isFocus: false } }
    );
    expect(result.current.effectiveCollapsed).toBe(true);
    // 进入焦点：仍折叠（强制，不写偏好——偏好本来就是折叠）
    rerender({ isFocus: true });
    expect(result.current.effectiveCollapsed).toBe(true);
    // 退出焦点：恢复到用户偏好（true）
    rerender({ isFocus: false });
    expect(result.current.effectiveCollapsed).toBe(true);
    // 偏好未被改写
    expect(localStorage.getItem(TOOLBAR_STORAGE_KEY)).toBe('1');
  });

  it('退出焦点恢复偏好为展开（进入前未折叠）', () => {
    const { result, rerender } = renderHook(
      ({ isFocus }: { isFocus: boolean }) => useToolbarCollapse({ isFocus }),
      { initialProps: { isFocus: false } }
    );
    // 进入焦点 → 强制折叠
    rerender({ isFocus: true });
    expect(result.current.effectiveCollapsed).toBe(true);
    // 退出焦点 → 恢复展开（偏好为 false）
    rerender({ isFocus: false });
    expect(result.current.effectiveCollapsed).toBe(false);
  });

  it('焦点内手动切换：仍不写偏好（仅影响本次焦点会话显示）', () => {
    const { result, rerender } = renderHook(
      ({ isFocus }: { isFocus: boolean }) => useToolbarCollapse({ isFocus }),
      { initialProps: { isFocus: false } }
    );
    rerender({ isFocus: true });
    expect(result.current.effectiveCollapsed).toBe(true);
    // 焦点内手动切回展开
    act(() => { result.current.toggleCollapse(); });
    expect(result.current.effectiveCollapsed).toBe(false);
    // 仍不写偏好
    expect(localStorage.getItem(TOOLBAR_STORAGE_KEY)).toBeNull();
    expect(result.current.prefCollapsed).toBe(false);
    // 退出焦点：恢复到偏好（展开 false）
    rerender({ isFocus: false });
    expect(result.current.effectiveCollapsed).toBe(false);
  });

  it('applyFocusCollapse / restoreOnFocusExit 显式调用（幂等）', () => {
    const { result } = renderHook(() => useToolbarCollapse({ isFocus: false }));
    act(() => { result.current.applyFocusCollapse(); });
    expect(result.current.effectiveCollapsed).toBe(true);
    expect(localStorage.getItem(TOOLBAR_STORAGE_KEY)).toBeNull();
    act(() => { result.current.restoreOnFocusExit(); });
    expect(result.current.effectiveCollapsed).toBe(false);
  });

  it('localStorage 抛错时静默降级（不崩溃，默认展开）', () => {
    const spy = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('blocked'); });
    const { result } = renderHook(() => useToolbarCollapse({ isFocus: false }));
    expect(result.current.effectiveCollapsed).toBe(false);
    spy.mockRestore();
  });
});
