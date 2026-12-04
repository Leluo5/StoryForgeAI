// M-Ed-4 T05：快捷键注册表与冲突检测单测。
// 覆盖：唯一 id、冲突检测（同 scope 同 keys）、优先级胜出、scope 生效规则、
//       同一命令多等价组合不算冲突、normalizeKeys。

import { describe, expect, it } from 'vitest';
import { createShortcutRegistry, normalizeKeys, type ShortcutBinding } from './registry';
import { DEFAULT_SHORTCUT_BINDINGS, DEFAULT_SHORTCUT_KEYS } from './defaults';

function binding(partial: Partial<ShortcutBinding> & { id: ShortcutBinding['id']; keys: string[] }): ShortcutBinding {
  return { scope: 'editor', label: partial.id, priority: 0, ...partial };
}

describe('createShortcutRegistry', () => {
  it('重复命令 id 保留首个', () => {
    const reg = createShortcutRegistry([
      binding({ id: 'comment.add', keys: ['Ctrl+Alt+M'] }),
      binding({ id: 'comment.add', keys: ['Ctrl+Alt+X'] }),
    ]);
    expect(reg.get('comment.add')?.keys).toEqual(['Ctrl+Alt+M']);
    expect(reg.all()).toHaveLength(1);
  });

  it('同 scope 同 keys 检测为冲突', () => {
    const reg = createShortcutRegistry([
      binding({ id: 'comment.add', keys: ['Ctrl+Alt+M'], priority: 1 }),
      binding({ id: 'ai.polish', keys: ['Ctrl+Alt+M'], priority: 0 }),
    ]);
    const conflicts = reg.findConflicts();
    expect(conflicts).toHaveLength(1);
    expect(conflicts[0]!.bindings).toHaveLength(2);
    // 高优先级胜出（首位）
    expect(conflicts[0]!.bindings[0]!.id).toBe('comment.add');
  });

  it('不同 scope 不算冲突', () => {
    const reg = createShortcutRegistry([
      binding({ id: 'comment.add', keys: ['Ctrl+Alt+M'], scope: 'editor' }),
      binding({ id: 'ai.polish', keys: ['Ctrl+Alt+M'], scope: 'global' }),
    ]);
    expect(reg.findConflicts()).toHaveLength(0);
  });

  it('同一命令多等价组合不算冲突', () => {
    const reg = createShortcutRegistry([
      binding({ id: 'comment.add', keys: ['Ctrl+Alt+M', 'Ctrl+Alt+M'] }),
    ]);
    expect(reg.findConflicts()).toHaveLength(0);
  });

  it('无冲突时返回空', () => {
    const reg = createShortcutRegistry([
      binding({ id: 'comment.add', keys: ['Ctrl+Alt+M'] }),
      binding({ id: 'ai.polish', keys: ['Ctrl+Alt+I'] }),
    ]);
    expect(reg.findConflicts()).toHaveLength(0);
  });
});

describe('isActive（scope 生效规则）', () => {
  const reg = createShortcutRegistry([
    binding({ id: 'comment.add', keys: ['Ctrl+Alt+M'], scope: 'editor' }),
    binding({ id: 'knowledge.search', keys: ['Ctrl+Alt+K'], scope: 'global' }),
    binding({ id: 'character.mark', keys: ['Ctrl+Alt+R'], scope: 'rightPanel' }),
  ]);

  it('编辑器聚焦时 editor 与 global 生效', () => {
    const editor = reg.get('comment.add')!;
    const global = reg.get('knowledge.search')!;
    expect(reg.isActive(editor, 'editor')).toBe(true);
    expect(reg.isActive(global, 'editor')).toBe(true);
  });

  it('编辑器聚焦时 rightPanel 不生效', () => {
    const right = reg.get('character.mark')!;
    expect(reg.isActive(right, 'editor')).toBe(false);
  });

  it('面板聚焦时对应 scope 与 global 生效', () => {
    const right = reg.get('character.mark')!;
    const global = reg.get('knowledge.search')!;
    expect(reg.isActive(right, 'rightPanel')).toBe(true);
    expect(reg.isActive(global, 'rightPanel')).toBe(true);
  });
});

describe('normalizeKeys', () => {
  it('统一修饰键大小写与顺序', () => {
    expect(normalizeKeys(['ctrl+alt+k'])).toEqual(['Ctrl+Alt+K']);
    expect(normalizeKeys(['Ctrl + Alt + M'])).toEqual(['Ctrl+Alt+M']);
  });

  it('字母键大写', () => {
    expect(normalizeKeys(['Shift+F10'])).toEqual(['Shift+F10']);
    expect(normalizeKeys(['ctrl+shift+i'])).toEqual(['Ctrl+Shift+I']);
  });
});

describe('默认绑定表', () => {
  it('默认键位表与绑定表一致', () => {
    for (const b of DEFAULT_SHORTCUT_BINDINGS) {
      expect(DEFAULT_SHORTCUT_KEYS[b.id]).toEqual(b.keys);
    }
  });

  it('默认绑定避开发布者冲突键（DevTools Ctrl+Shift+I / Firefox Ctrl+Shift+K）', () => {
    const keys = DEFAULT_SHORTCUT_BINDINGS.flatMap((b) => normalizeKeys(b.keys));
    expect(keys).not.toContain('Ctrl+Shift+I');
    expect(keys).not.toContain('Ctrl+Shift+K');
  });

  it('默认绑定无冲突', () => {
    const reg = createShortcutRegistry(DEFAULT_SHORTCUT_BINDINGS);
    expect(reg.findConflicts()).toHaveLength(0);
  });
});
