import { describe, expect, it } from 'vitest';
import {
  PANEL_HOTKEY_STORAGE_KEY,
  isEditableTarget,
  isPanelHotkeyEnabled,
  resolvePanelHotkey,
  setPanelHotkeyEnabled
} from './panel-hotkeys';

function memoryStorage(initial: Record<string, string> = {}) {
  const map = new Map(Object.entries(initial));
  return {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => { map.set(key, value); },
    dump: () => Object.fromEntries(map)
  };
}

const base = { ctrlKey: true, altKey: true, metaKey: false, shiftKey: false, target: null };

describe('W20 面板快捷键', () => {
  it('默认开启，显式关闭后停用', () => {
    const storage = memoryStorage();
    expect(isPanelHotkeyEnabled(storage)).toBe(true);
    setPanelHotkeyEnabled(false, storage);
    expect(storage.dump()[PANEL_HOTKEY_STORAGE_KEY]).toBe('0');
    expect(isPanelHotkeyEnabled(storage)).toBe(false);
    setPanelHotkeyEnabled(true, storage);
    expect(isPanelHotkeyEnabled(storage)).toBe(true);
  });

  it('Ctrl+Alt+方向键映射到切换与开合', () => {
    expect(resolvePanelHotkey({ ...base, key: 'ArrowRight' }, true)).toBe('next');
    expect(resolvePanelHotkey({ ...base, key: 'ArrowLeft' }, true)).toBe('prev');
    expect(resolvePanelHotkey({ ...base, key: 'ArrowUp' }, true)).toBe('expand');
    expect(resolvePanelHotkey({ ...base, key: 'ArrowDown' }, true)).toBe('collapse');
  });

  it('缺少 Ctrl 或 Alt、带 Shift/Meta 时不触发', () => {
    expect(resolvePanelHotkey({ ...base, ctrlKey: false, key: 'ArrowRight' }, true)).toBeNull();
    expect(resolvePanelHotkey({ ...base, altKey: false, key: 'ArrowRight' }, true)).toBeNull();
    expect(resolvePanelHotkey({ ...base, shiftKey: true, key: 'ArrowRight' }, true)).toBeNull();
    expect(resolvePanelHotkey({ ...base, metaKey: true, key: 'ArrowRight' }, true)).toBeNull();
    expect(resolvePanelHotkey({ ...base, key: 'ArrowRight' }, false)).toBeNull();
  });

  it('输入框聚焦不拦截', () => {
    const input = { tagName: 'INPUT' } as unknown as EventTarget;
    const textarea = { tagName: 'TEXTAREA' } as unknown as EventTarget;
    const editable = { tagName: 'DIV', isContentEditable: true } as unknown as EventTarget;
    expect(isEditableTarget(input)).toBe(true);
    expect(isEditableTarget(textarea)).toBe(true);
    expect(isEditableTarget(editable)).toBe(true);
    expect(resolvePanelHotkey({ ...base, key: 'ArrowRight', target: input }, true)).toBeNull();
    expect(resolvePanelHotkey({ ...base, key: 'ArrowRight', target: editable }, true)).toBeNull();
    expect(isEditableTarget({ tagName: 'BUTTON' } as unknown as EventTarget)).toBe(false);
  });
});
