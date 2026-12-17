import { act, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { isPaletteShortcut, useCommandPalette } from './use-command-palette';

// 真源：M3c-12 03-任务规划 T01 验收；CMD-01（双键可开/关）。

function press(init: KeyboardEventInit): KeyboardEvent {
  return new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init });
}

function dispatchKey(init: KeyboardEventInit): KeyboardEvent {
  const event = press(init);
  act(() => { window.dispatchEvent(event); });
  return event;
}

afterEach(() => { /* 每个用例独立渲染 hook，监听在卸载时移除 */ });

describe('isPaletteShortcut', () => {
  it('识别 Ctrl/Cmd+K 与 Ctrl/Cmd+Shift+P', () => {
    expect(isPaletteShortcut({ key: 'k', ctrlKey: true })).toBe(true);
    expect(isPaletteShortcut({ key: 'K', metaKey: true })).toBe(true);
    expect(isPaletteShortcut({ key: 'p', ctrlKey: true, shiftKey: true })).toBe(true);
    expect(isPaletteShortcut({ key: 'P', metaKey: true, shiftKey: true })).toBe(true);
  });

  it('排除无修饰键、Alt 组合与 Ctrl+Shift+K', () => {
    expect(isPaletteShortcut({ key: 'k' })).toBe(false);
    expect(isPaletteShortcut({ key: 'k', ctrlKey: true, altKey: true })).toBe(false);
    expect(isPaletteShortcut({ key: 'k', ctrlKey: true, shiftKey: true })).toBe(false);
    expect(isPaletteShortcut({ key: 'p', ctrlKey: true })).toBe(false);
    expect(isPaletteShortcut({ key: 'x', ctrlKey: true })).toBe(false);
  });
});

describe('useCommandPalette（M3c-12 T01）', () => {
  it('Ctrl/Cmd+K 打开并阻止浏览器默认行为', () => {
    const { result } = renderHook(() => useCommandPalette(true));
    expect(result.current.open).toBe(false);
    const event = dispatchKey({ key: 'k', ctrlKey: true });
    expect(result.current.open).toBe(true);
    expect(event.defaultPrevented).toBe(true);
  });

  it('备用键 Ctrl+Shift+P 同样可打开', () => {
    const { result } = renderHook(() => useCommandPalette(true));
    const event = dispatchKey({ key: 'p', ctrlKey: true, shiftKey: true });
    expect(result.current.open).toBe(true);
    expect(event.defaultPrevented).toBe(true);
  });

  it('再次按键关闭（双键可开可关）', () => {
    const { result } = renderHook(() => useCommandPalette(true));
    dispatchKey({ key: 'k', metaKey: true });
    expect(result.current.open).toBe(true);
    dispatchKey({ key: 'k', metaKey: true });
    expect(result.current.open).toBe(false);
    dispatchKey({ key: 'p', metaKey: true, shiftKey: true });
    expect(result.current.open).toBe(true);
    dispatchKey({ key: 'p', metaKey: true, shiftKey: true });
    expect(result.current.open).toBe(false);
  });

  it('开关关闭时不监听键位（回滚口径）', () => {
    const { result } = renderHook(() => useCommandPalette(false));
    const event = dispatchKey({ key: 'k', ctrlKey: true });
    expect(result.current.open).toBe(false);
    expect(event.defaultPrevented).toBe(false);
  });

  it('开关从开到关时清空打开态且移除监听', () => {
    const { result, rerender } = renderHook(({ enabled }) => useCommandPalette(enabled), {
      initialProps: { enabled: true },
    });
    dispatchKey({ key: 'k', ctrlKey: true });
    expect(result.current.open).toBe(true);
    rerender({ enabled: false });
    expect(result.current.open).toBe(false);
    const event = dispatchKey({ key: 'k', ctrlKey: true });
    expect(result.current.open).toBe(false);
    expect(event.defaultPrevented).toBe(false);
  });

  it('普通输入不触发（无修饰键）', () => {
    const { result } = renderHook(() => useCommandPalette(true));
    const event = dispatchKey({ key: 'k' });
    expect(result.current.open).toBe(false);
    expect(event.defaultPrevented).toBe(false);
  });

  it('暴露 open/close/toggle 命令式入口', () => {
    const { result } = renderHook(() => useCommandPalette(true));
    act(() => { result.current.openPalette(); });
    expect(result.current.open).toBe(true);
    act(() => { result.current.closePalette(); });
    expect(result.current.open).toBe(false);
    act(() => { result.current.togglePalette(); });
    expect(result.current.open).toBe(true);
  });
});
