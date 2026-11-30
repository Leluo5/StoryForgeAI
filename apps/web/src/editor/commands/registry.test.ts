import { describe, expect, it } from 'vitest';
import { createCommandRegistry, groupOrder } from './registry';
import type { CommandId, EditorCommand } from '../types';

// id 形参放宽为 string：测试常以中文标签作 id 构造命令（如 '添加评论'），
// 运行时无需是合法 CommandId；断言处再收窄。
function cmd(id: string, group: EditorCommand['group'], label = id): EditorCommand {
  return { id: id as CommandId, label, group, run: () => true };
}

const commands: EditorCommand[] = [
  cmd('comment.add', 'annotate', '添加评论'),
  cmd('todo.add', 'annotate', '添加待办'),
  cmd('ai.polish', 'ai', '润色…'),
  cmd('ai.rewrite', 'ai', '改写…'),
  cmd('knowledge.reference', 'knowledge', '引用到知识库'),
  cmd('edit.cut', 'edit', '剪切'),
  cmd('edit.copy', 'edit', '复制'),
  cmd('export.copyMarkdown', 'export', '复制为 Markdown'),
];

describe('createCommandRegistry', () => {
  it('looks up a command by id', () => {
    const registry = createCommandRegistry(commands);
    expect(registry.get('ai.polish')?.label).toBe('润色…');
    expect(registry.get('edit.cut')?.group).toBe('edit');
  });

  it('returns undefined for an unknown id', () => {
    const registry = createCommandRegistry(commands);
    expect(registry.get('ai.continue')).toBeUndefined();
  });

  it('deduplicates repeated ids, keeping the first (注册顺序决定)', () => {
    const registry = createCommandRegistry([cmd('ai.polish', 'ai', 'first'), cmd('ai.polish', 'ai', 'second')]);
    expect(registry.get('ai.polish')?.label).toBe('first');
  });

  it('groups commands by group id', () => {
    const registry = createCommandRegistry(commands);
    expect(registry.byGroup('annotate').map((c) => c.id)).toEqual(['comment.add', 'todo.add']);
    expect(registry.byGroup('ai').map((c) => c.id)).toEqual(['ai.polish', 'ai.rewrite']);
  });

  it('returns all commands in registration order (D12 三入口共用同一 id 集合)', () => {
    const registry = createCommandRegistry(commands);
    expect(registry.all().map((c) => c.id)).toEqual(commands.map((c) => c.id));
  });
});

describe('groupOrder', () => {
  it('keeps the five-group order (D01)', () => {
    expect(groupOrder()).toEqual(['annotate', 'ai', 'knowledge', 'edit', 'export']);
  });
});
