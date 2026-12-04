// M-Ed-4 T05：快捷键运行时执行器单测。
// 覆盖：键位匹配、scope 生效、when 条件、preventDefault、getFocusScope 注入。

import { describe, expect, it, vi } from 'vitest';
import { createShortcutRegistry, type ShortcutBinding } from './registry';
import { createShortcutHandler, eventToKeyCombo, matchesKeys } from './handler';

function binding(partial: Partial<ShortcutBinding> & { id: ShortcutBinding['id']; keys: string[] }): ShortcutBinding {
  return { scope: 'editor', label: partial.id, priority: 0, ...partial };
}

function keyEvent(combo: string): KeyboardEvent {
  const e = new KeyboardEvent('keydown', { bubbles: true, cancelable: true });
  Object.defineProperty(e, 'ctrlKey', { value: combo.includes('Ctrl') });
  Object.defineProperty(e, 'shiftKey', { value: combo.includes('Shift') });
  Object.defineProperty(e, 'altKey', { value: combo.includes('Alt') });
  Object.defineProperty(e, 'metaKey', { value: combo.includes('Meta') });
  const key = combo.split('+').filter((p) => !['Ctrl', 'Shift', 'Alt', 'Meta'].includes(p))[0] ?? '';
  Object.defineProperty(e, 'key', { value: key });
  return e;
}

describe('eventToKeyCombo', () => {
  it('组合修饰键', () => {
    expect(eventToKeyCombo(keyEvent('Ctrl+Alt+K'))).toBe('Ctrl+Alt+K');
    expect(eventToKeyCombo(keyEvent('Ctrl+Shift+I'))).toBe('Ctrl+Shift+I');
  });

  it('纯修饰键不构成主键', () => {
    const e = keyEvent('Ctrl');
    expect(eventToKeyCombo(e)).toBe('Ctrl');
  });

  it('字母大写', () => {
    expect(eventToKeyCombo(keyEvent('Ctrl+K'))).toBe('Ctrl+K');
  });
});

describe('matchesKeys', () => {
  const b = binding({ id: 'comment.add', keys: ['Ctrl+Alt+M'] });
  it('精确匹配', () => {
    expect(matchesKeys('Ctrl+Alt+M', b)).toBe(true);
    expect(matchesKeys('Ctrl+Alt+I', b)).toBe(false);
  });
});

describe('createShortcutHandler', () => {
  it('命中 editor scope 执行并 preventDefault', () => {
    const reg = createShortcutRegistry([
      binding({ id: 'comment.add', keys: ['Ctrl+Alt+M'], scope: 'editor' }),
    ]);
    const execute = vi.fn(() => true);
    const handler = createShortcutHandler({ registry: reg, execute, focusScope: 'editor' });
    const e = keyEvent('Ctrl+Alt+M');
    const handled = handler.handle(e);
    expect(handled).toBe(true);
    expect(execute).toHaveBeenCalledOnce();
    expect(e.defaultPrevented).toBe(true);
  });

  it('编辑器聚焦时 rightPanel 绑定不执行', () => {
    const reg = createShortcutRegistry([
      binding({ id: 'character.mark', keys: ['Ctrl+Alt+R'], scope: 'rightPanel' }),
    ]);
    const execute = vi.fn(() => true);
    const handler = createShortcutHandler({ registry: reg, execute, focusScope: 'editor' });
    const handled = handler.handle(keyEvent('Ctrl+Alt+R'));
    expect(handled).toBe(false);
    expect(execute).not.toHaveBeenCalled();
  });

  it('when 返回 false 时不执行', () => {
    const reg = createShortcutRegistry([
      binding({ id: 'ai.polish', keys: ['Ctrl+Alt+I'], scope: 'editor', when: () => false }),
    ]);
    const execute = vi.fn(() => true);
    const handler = createShortcutHandler({ registry: reg, execute, focusScope: 'editor' });
    const handled = handler.handle(keyEvent('Ctrl+Alt+I'));
    expect(handled).toBe(false);
    expect(execute).not.toHaveBeenCalled();
  });

  it('getFocusScope 动态获取', () => {
    let scope: 'editor' | 'rightPanel' = 'editor';
    const reg = createShortcutRegistry([
      binding({ id: 'knowledge.search', keys: ['Ctrl+Alt+K'], scope: 'global' }),
    ]);
    const execute = vi.fn(() => true);
    const handler = createShortcutHandler({ registry: reg, execute, getFocusScope: () => scope });
    handler.handle(keyEvent('Ctrl+Alt+K'));
    expect(execute).toHaveBeenCalledTimes(1);
    scope = 'rightPanel';
    handler.handle(keyEvent('Ctrl+Alt+K'));
    expect(execute).toHaveBeenCalledTimes(2); // global 恒生效
  });

  it('execute 返回 false 不 preventDefault', () => {
    const reg = createShortcutRegistry([
      binding({ id: 'comment.add', keys: ['Ctrl+Alt+M'], scope: 'editor' }),
    ]);
    const execute = vi.fn(() => false);
    const handler = createShortcutHandler({ registry: reg, execute, focusScope: 'editor' });
    const e = keyEvent('Ctrl+Alt+M');
    handler.handle(e);
    expect(e.defaultPrevented).toBe(false);
  });
});
