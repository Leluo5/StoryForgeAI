import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  useWorkbenchMode,
  resolveSidebarOnExit,
  type WorkbenchModeOptions,
} from './use-workbench-mode';
import type { EscLayer } from '../../editor/lib/esc';

function makeOptions(overrides: Partial<WorkbenchModeOptions> = {}): WorkbenchModeOptions {
  return {
    saveState: 'synced',
    leftExpanded: true,
    rightExpanded: true,
    escStack: [],
    ...overrides,
  };
}

describe('useWorkbenchMode（T11 焦点模式状态机）', () => {
  beforeEach(() => {
    // jsdom 提供真实 localStorage；每例清空保证互不污染
    localStorage.clear();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('冷启动默认标准模式（§3.9：记忆 editor.mode 但不自动进焦点）', () => {
    localStorage.setItem('editor.mode', 'focus');
    const { result } = renderHook(() => useWorkbenchMode(makeOptions()));
    expect(result.current.isFocus).toBe(false);
  });

  it('无持久化记忆时默认标准模式', () => {
    localStorage.clear();
    const { result } = renderHook(() => useWorkbenchMode(makeOptions()));
    expect(result.current.isFocus).toBe(false);
  });

  it('进入焦点模式：捕获恢复意图并置 isFocus = true', () => {
    const { result } = renderHook(() => useWorkbenchMode(makeOptions({ leftExpanded: true, rightExpanded: false })));
    act(() => result.current.enterFocus());
    expect(result.current.isFocus).toBe(true);
    expect(localStorage.getItem('editor.mode')).toBe('focus');
  });

  it('退出焦点模式：isFocus = false，持久化回 standard', () => {
    const { result } = renderHook(() => useWorkbenchMode(makeOptions()));
    act(() => result.current.enterFocus());
    act(() => result.current.exitFocus());
    expect(result.current.isFocus).toBe(false);
    expect(localStorage.getItem('editor.mode')).toBe('standard');
  });

  it('toggleFocus 切换：标准 → 焦点 → 标准', () => {
    const { result } = renderHook(() => useWorkbenchMode(makeOptions()));
    expect(result.current.isFocus).toBe(false);
    act(() => result.current.toggleFocus());
    expect(result.current.isFocus).toBe(true);
    act(() => result.current.toggleFocus());
    expect(result.current.isFocus).toBe(false);
  });

  it('Esc 无浮层时退出焦点模式（§3.6 Esc 链最后一道）', () => {
    const { result } = renderHook(() => useWorkbenchMode(makeOptions()));
    act(() => result.current.enterFocus());
    expect(result.current.isFocus).toBe(true);
    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    });
    expect(result.current.isFocus).toBe(false);
  });

  it('Esc 有浮层时不退出焦点模式（浮层优先，§3.6）', () => {
    const stack: EscLayer[] = [{ kind: 'overlay' }];
    const { result } = renderHook(() => useWorkbenchMode(makeOptions({ escStack: stack })));
    act(() => result.current.enterFocus());
    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    });
    expect(result.current.isFocus).toBe(true);
  });

  it('非 Escape 键不退出焦点模式', () => {
    const { result } = renderHook(() => useWorkbenchMode(makeOptions()));
    act(() => result.current.enterFocus());
    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
    });
    expect(result.current.isFocus).toBe(true);
  });

  it('冲突 / 恢复中自动退出焦点模式（§3.9 冲突行）', () => {
    const { result, rerender } = renderHook(
      ({ saveState }: { saveState: string }) => useWorkbenchMode(makeOptions({ saveState })),
      { initialProps: { saveState: 'synced' } }
    );
    act(() => result.current.enterFocus());
    expect(result.current.isFocus).toBe(true);
    rerender({ saveState: 'conflict' });
    expect(result.current.isFocus).toBe(false);
  });

  it('saved / saving 不触发自动退出', () => {
    const { result, rerender } = renderHook(
      ({ saveState }: { saveState: string }) => useWorkbenchMode(makeOptions({ saveState })),
      { initialProps: { saveState: 'saving' } }
    );
    act(() => result.current.enterFocus());
    rerender({ saveState: 'saved' });
    expect(result.current.isFocus).toBe(true);
  });
});

describe('resolveSidebarOnExit（§3.9 恢复意图）', () => {
  it('无手动变更时按进入前意图恢复', () => {
    // 进入时左开右关 → 退出按意图还原
    expect(resolveSidebarOnExit({ left: true, right: false }, null)).toEqual({ left: true, right: false });
  });

  it('手动开过侧栏以最新为准（§3.9 手动修改优先）', () => {
    const intent = { left: true, right: false };
    const manual = { left: false, right: true };
    expect(resolveSidebarOnExit(intent, manual)).toEqual({ left: false, right: true });
  });

  it('intent 为 null（未进入过焦点）时回退默认收起', () => {
    expect(resolveSidebarOnExit(null, null)).toEqual({ left: false, right: false });
  });
});

describe('useWorkbenchMode 打字机态（T12 §4.3 FSM）', () => {
  it('初始 isTypewriter = false（冷启动标准）', () => {
    const { result } = renderHook(() => useWorkbenchMode(makeOptions()));
    expect(result.current.isTypewriter).toBe(false);
  });

  it('enterTypewriter 未在焦点时自动先进入焦点（standard→focus→typewriter）', () => {
    const { result } = renderHook(() => useWorkbenchMode(makeOptions()));
    act(() => result.current.enterTypewriter());
    expect(result.current.isFocus).toBe(true);
    expect(result.current.isTypewriter).toBe(true);
  });

  it('toggleTypewriter：typewriter → focus（保留 isFocus）', () => {
    const { result } = renderHook(() => useWorkbenchMode(makeOptions()));
    act(() => result.current.enterTypewriter());
    expect(result.current.isTypewriter).toBe(true);
    act(() => result.current.toggleTypewriter());
    expect(result.current.isTypewriter).toBe(false);
    expect(result.current.isFocus).toBe(true);
  });

  it('exitFocus 时必退出打字机（focus/typewriter → standard）', () => {
    const { result } = renderHook(() => useWorkbenchMode(makeOptions()));
    act(() => result.current.enterTypewriter());
    expect(result.current.isTypewriter).toBe(true);
    act(() => result.current.exitFocus());
    expect(result.current.isTypewriter).toBe(false);
    expect(result.current.isFocus).toBe(false);
  });

  it('Esc 时打字机态先退打字机再退焦点（typewriter → focus → standard）', () => {
    const { result } = renderHook(() => useWorkbenchMode(makeOptions({ escStack: [] })));
    act(() => result.current.enterTypewriter());
    expect(result.current.isTypewriter).toBe(true);
    expect(result.current.isFocus).toBe(true);
    // Esc 1 次：退打字机，保留焦点
    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    });
    expect(result.current.isTypewriter).toBe(false);
    expect(result.current.isFocus).toBe(true);
    // Esc 2 次：退焦点
    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    });
    expect(result.current.isFocus).toBe(false);
  });
});
