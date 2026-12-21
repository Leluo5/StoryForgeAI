import { describe, expect, it } from 'vitest';
import { resolveEditorTabHotkey } from './editor-tab-hotkeys';

function key(init: Partial<KeyboardEvent> & { key: string }): KeyboardEvent {
  return new KeyboardEvent('keydown', {
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    shiftKey: false,
    ...init
  });
}

describe('resolveEditorTabHotkey', () => {
  it('Ctrl/Cmd+Tab 循环，Shift 反方向', () => {
    expect(resolveEditorTabHotkey(key({ key: 'Tab', ctrlKey: true }))).toEqual({ kind: 'cycle', direction: 1 });
    expect(resolveEditorTabHotkey(key({ key: 'Tab', ctrlKey: true, shiftKey: true }))).toEqual({ kind: 'cycle', direction: -1 });
    expect(resolveEditorTabHotkey(key({ key: 'Tab', metaKey: true }))).toEqual({ kind: 'cycle', direction: 1 });
  });

  it('Ctrl/Cmd+W 关闭、Ctrl/Cmd+T 新建', () => {
    expect(resolveEditorTabHotkey(key({ key: 'w', ctrlKey: true }))).toEqual({ kind: 'close' });
    expect(resolveEditorTabHotkey(key({ key: 'T', metaKey: true }))).toEqual({ kind: 'new' });
  });

  it('Alt+1..8 直达，Alt+9 / Alt+0 不识别', () => {
    expect(resolveEditorTabHotkey(key({ key: '1', altKey: true }))).toEqual({ kind: 'jump', index: 0 });
    expect(resolveEditorTabHotkey(key({ key: '8', altKey: true }))).toEqual({ kind: 'jump', index: 7 });
    expect(resolveEditorTabHotkey(key({ key: '9', altKey: true }))).toBeNull();
    expect(resolveEditorTabHotkey(key({ key: '0', altKey: true }))).toBeNull();
  });

  it('普通输入与组合键不误伤正文', () => {
    expect(resolveEditorTabHotkey(key({ key: 'a' }))).toBeNull();
    expect(resolveEditorTabHotkey(key({ key: 'Tab' }))).toBeNull();
    expect(resolveEditorTabHotkey(key({ key: 'w', ctrlKey: true, altKey: true }))).toBeNull();
    expect(resolveEditorTabHotkey(key({ key: 't', ctrlKey: true, shiftKey: true }))).toBeNull();
  });

  it('输入法合成中不拦截', () => {
    expect(resolveEditorTabHotkey(key({ key: 'Tab', ctrlKey: true, isComposing: true }))).toBeNull();
  });

  it('Alt+数字在输入控件内放行', () => {
    const input = document.createElement('input');
    expect(resolveEditorTabHotkey({ key: '2', ctrlKey: false, metaKey: false, altKey: true, shiftKey: false, target: input })).toBeNull();
    expect(resolveEditorTabHotkey({ key: 'Tab', ctrlKey: true, metaKey: false, altKey: false, shiftKey: false, target: input }))
      .toEqual({ kind: 'cycle', direction: 1 });
  });
});
