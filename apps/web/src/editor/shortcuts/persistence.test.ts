// M-Ed-4 T06：键位设置与恢复默认单测。
// 覆盖：非法组合拒绝（无修饰键/纯修饰键/重复/空）、本地持久化（save/load/reset/resetAll）、
//       改键生效（resolveKeys 叠加默认）、恢复默认。

import { describe, expect, it } from 'vitest';
import {
  createShortcutPersistence,
  validateKeyCombo,
  validateKeyBindings,
  resolveKeys,
  SHORTCUT_STORAGE_KEY
} from './persistence';
import { DEFAULT_SHORTCUT_KEYS } from './defaults';

describe('validateKeyCombo（非法组合拒绝）', () => {
  it('合法组合通过', () => {
    expect(validateKeyCombo('Ctrl+Alt+K').ok).toBe(true);
    expect(validateKeyCombo('Ctrl+Shift+M').ok).toBe(true);
    expect(validateKeyCombo('Alt+Enter').ok).toBe(true);
  });

  it('无修饰键拒绝', () => {
    const v = validateKeyCombo('K');
    expect(v.ok).toBe(false);
    expect(v.reason).toContain('修饰键');
  });

  it('纯修饰键拒绝（缺主键）', () => {
    const v = validateKeyCombo('Ctrl+Alt');
    expect(v.ok).toBe(false);
    expect(v.reason).toContain('主键');
  });

  it('空组合拒绝', () => {
    expect(validateKeyCombo('').ok).toBe(false);
    expect(validateKeyCombo('   ').ok).toBe(false);
  });

  it('重复按键拒绝', () => {
    const v = validateKeyCombo('Ctrl+Ctrl+K');
    expect(v.ok).toBe(false);
    expect(v.reason).toContain('重复');
  });

  it('多主键拒绝', () => {
    const v = validateKeyCombo('Ctrl+K+M');
    expect(v.ok).toBe(false);
    expect(v.reason).toContain('主键');
  });
});

describe('validateKeyBindings', () => {
  it('空数组拒绝', () => {
    expect(validateKeyBindings([]).ok).toBe(false);
  });
  it('任一非法则整组拒绝', () => {
    expect(validateKeyBindings(['Ctrl+Alt+K', 'K']).ok).toBe(false);
  });
});

describe('createShortcutPersistence', () => {
  function memoryStorage(): Storage & { _data: Map<string, string> } {
    const data = new Map<string, string>();
    return {
      _data: data,
      getItem: (k: string) => data.get(k) ?? null,
      setItem: (k: string, v: string) => { data.set(k, v); },
      removeItem: (k: string) => { data.delete(k); },
      clear: () => data.clear(),
      key: (i: number) => [...data.keys()][i] ?? null,
      get length() { return data.size; }
    } as Storage & { _data: Map<string, string> };
  }

  it('保存并加载改键', () => {
    const storage = memoryStorage();
    const p = createShortcutPersistence(storage);
    p.save('comment.add', ['Ctrl+Alt+X']);
    expect(p.load()['comment.add']).toEqual(['Ctrl+Alt+X']);
    expect(storage.getItem(SHORTCUT_STORAGE_KEY)).toBeTruthy();
  });

  it('恢复默认一键清空全部', () => {
    const storage = memoryStorage();
    const p = createShortcutPersistence(storage);
    p.save('comment.add', ['Ctrl+Alt+X']);
    p.save('ai.polish', ['Ctrl+Alt+Z']);
    p.resetAll();
    expect(p.load()).toEqual({});
    expect(storage.getItem(SHORTCUT_STORAGE_KEY)).toBeNull();
  });

  it('恢复单命令默认', () => {
    const storage = memoryStorage();
    const p = createShortcutPersistence(storage);
    p.save('comment.add', ['Ctrl+Alt+X']);
    p.reset('comment.add');
    expect(p.load()).toEqual({});
  });

  it('损坏 JSON 容错为空', () => {
    const storage = memoryStorage();
    storage.setItem(SHORTCUT_STORAGE_KEY, 'not-json{{{');
    const p = createShortcutPersistence(storage);
    expect(p.load()).toEqual({});
  });

  it('无 storage 降级内存（SSR 守卫）', () => {
    const p = createShortcutPersistence(undefined as unknown as Storage);
    p.save('comment.add', ['Ctrl+Alt+X']);
    expect(p.load()['comment.add']).toEqual(['Ctrl+Alt+X']);
    p.resetAll();
    expect(p.load()).toEqual({});
  });
});

describe('resolveKeys（改键生效）', () => {
  it('无覆盖用默认', () => {
    expect(resolveKeys('comment.add', {})).toEqual(DEFAULT_SHORTCUT_KEYS['comment.add']);
  });
  it('有覆盖用覆盖', () => {
    expect(resolveKeys('comment.add', { 'comment.add': ['Ctrl+Alt+X'] })).toEqual(['Ctrl+Alt+X']);
  });
  it('未知命令回退空数组', () => {
    expect(resolveKeys('nonexistent', {})).toEqual([]);
  });
});
