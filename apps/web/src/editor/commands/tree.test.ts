import { describe, expect, it } from 'vitest';
import { buildCommandTree, filterMenuItems, GROUP_LABELS } from './tree';
import { createCommandRegistry } from './registry';
import type { CommandId, EditorCommand, EditorCommandContext } from '../types';

function ctx(overrides: Partial<EditorCommandContext> = {}): EditorCommandContext {
  return {
    snapshot: { from: 0, to: 10, text: '这是一段测试文字', baseVersion: 1 },
    readonly: false,
    saveState: 'saved',
    aiTaskRunning: false,
    capabilities: { knowledge: true, recommend: true, roleMarks: true, aiMenu: false },
    params: {},
    ...overrides,
  };
}

// id 形参放宽为 string：测试常以中文标签作 id 构造命令，运行时无需是合法 CommandId。
function cmd(
  id: string,
  group: EditorCommand['group'],
  label = id,
  extra: Partial<EditorCommand> = {}
): EditorCommand {
  return { id: id as CommandId, label, group, run: () => true, ...extra };
}

const commands: EditorCommand[] = [
  cmd('comment.add', 'annotate', '添加评论'),
  cmd('todo.add', 'annotate', '添加待办'),
  cmd('ai.polish', 'ai', '润色…'),
  cmd('ai.expand', 'ai', '扩写…'),
  cmd('ai.condense', 'ai', '缩写…'),
  cmd('ai.rewrite', 'ai', '改写…'),
  cmd('knowledge.reference', 'knowledge', '引用到知识库'),
  cmd('knowledge.search', 'knowledge', '搜索知识库'),
  cmd('knowledge.recommend', 'knowledge', '相关推荐'),
  cmd('character.insert', 'knowledge', '插入角色名'),
  cmd('character.mark', 'knowledge', '标记角色出场'),
  cmd('edit.cut', 'edit', '剪切'),
  cmd('edit.copy', 'edit', '复制'),
  cmd('edit.paste', 'edit', '粘贴'),
  cmd('edit.bold', 'edit', '加粗'),
  cmd('edit.italic', 'edit', '斜体'),
  cmd('edit.clearFormat', 'edit', '清除格式'),
  cmd('export.copyMarkdown', 'export', '复制为 Markdown'),
];

describe('buildCommandTree', () => {
  it('builds the five-group tree in MENU_GROUP_ORDER (D01)', () => {
    const registry = createCommandRegistry(commands);
    const tree = buildCommandTree(ctx(), registry);
    expect(tree.map((g) => g.id)).toEqual(['annotate', 'ai', 'knowledge', 'edit', 'export']);
    expect(tree.map((g) => g.label)).toEqual([
      GROUP_LABELS.annotate,
      GROUP_LABELS.ai,
      GROUP_LABELS.knowledge,
      GROUP_LABELS.edit,
      GROUP_LABELS.export,
    ]);
  });

  it('keeps group ordering regardless of registration order (empty group keeps its slot)', () => {
    const registry = createCommandRegistry([cmd('edit.copy', 'edit', '复制'), cmd('comment.add', 'annotate', '添加评论')]);
    const tree = buildCommandTree(ctx(), registry);
    expect(tree.map((g) => g.id)).toEqual(['annotate', 'ai', 'knowledge', 'edit', 'export']);
    expect(tree[0]?.items.map((i) => i.id)).toEqual(['comment.add']);
    expect(tree[1]?.items).toEqual([]); // ai 组空骨架
    expect(tree[3]?.items.map((i) => i.id)).toEqual(['edit.copy']);
  });

  it('filters out hidden items (C7 能力缺失不渲染)', () => {
    const registry = createCommandRegistry([
      cmd('ai.polish', 'ai', '润色…', {
        when: () => ({ available: false, hidden: true, reason: 'AI 未就绪' }),
      }),
      cmd('edit.copy', 'edit', '复制'),
    ]);
    const tree = buildCommandTree(ctx(), registry);
    expect(tree.find((g) => g.id === 'ai')!.items).toEqual([]);
    expect(tree.find((g) => g.id === 'edit')!.items.map((i) => i.id)).toEqual(['edit.copy']);
  });

  it('marks disabled items with available=false and a reason (禁用矩阵)', () => {
    const registry = createCommandRegistry([
      cmd('edit.copy', 'edit', '复制', {
        when: () => ({ available: false, reason: '当前标签只读' }),
      }),
    ]);
    const tree = buildCommandTree(ctx({ readonly: true }), registry);
    const item = tree.find((g) => g.id === 'edit')!.items[0]!;
    expect(item.available).toBe(false);
    expect(item.hidden).toBe(false);
    expect(item.reason).toBe('当前标签只读');
  });

  it('prefixes the label with remembered params (D25 结果前置：润色（更网文）)', () => {
    const registry = createCommandRegistry(commands);
    const tree = buildCommandTree(ctx({ params: { 'ai.polish': { tone: 'webnovel' } } }), registry);
    const polish = tree.find((g) => g.id === 'ai')!.items.find((i) => i.id === 'ai.polish')!;
    expect(polish.label).toBe('润色（更网文）');
    expect(polish.defaultParam).toBe('{"tone":"webnovel"}');
  });

  it('renders the neutral label when no memory is hit (D25)', () => {
    const registry = createCommandRegistry(commands);
    const tree = buildCommandTree(ctx(), registry);
    const polish = tree.find((g) => g.id === 'ai')!.items.find((i) => i.id === 'ai.polish')!;
    expect(polish.label).toBe('润色…');
    expect(polish.defaultParam).toBeUndefined();
  });

  // ─────────────────────────── W22：推荐项插入与耗时标记 ───────────────────────────

  it('W22: 推荐项插入本组首位，主组动作之间保持原顺序', () => {
    const registry = createCommandRegistry([
      cmd('ai.polish', 'ai', '润色…'),
      cmd('ai.tone', 'ai', '改语气', { recommended: true, cost: 'medium' }),
      cmd('ai.expand', 'ai', '扩写…'),
      cmd('ai.subtext', 'ai', '加潜台词', { recommended: true, cost: 'medium' })
    ]);
    const tree = buildCommandTree(ctx(), registry);
    expect(tree.find((g) => g.id === 'ai')!.items.map((item) => item.id)).toEqual([
      'ai.tone',
      'ai.subtext',
      'ai.polish',
      'ai.expand'
    ]);
    expect(tree.find((g) => g.id === 'ai')!.items[0]!.cost).toBe('medium');
    expect(tree.find((g) => g.id === 'ai')!.items[0]!.recommended).toBe(true);
    expect(tree.find((g) => g.id === 'ai')!.items[2]!.recommended).toBeUndefined();
  });

  it('W22: labelFor 动态标签优先于记忆参数，childItems 作为实体子菜单', () => {
    const registry = createCommandRegistry([
      cmd('character.card', 'knowledge', '打开角色卡', {
        cost: 'short',
        recommended: true,
        labelFor: () => '打开角色卡：林晚 · 主角',
        childItems: () => [
          { id: 'character.card:a' as CommandId, label: '林晚 · 主角', available: true, hidden: false, entityId: 'a', parentId: 'character.card' },
          { id: 'character.card:b' as CommandId, label: '林晚 · 反派', available: true, hidden: false, entityId: 'b', parentId: 'character.card' }
        ]
      })
    ]);
    const tree = buildCommandTree(ctx(), registry);
    const item = tree.find((g) => g.id === 'knowledge')!.items[0]!;
    expect(item.label).toBe('打开角色卡：林晚 · 主角');
    expect(item.children?.map((child) => child.entityId)).toEqual(['a', 'b']);
    expect(item.cost).toBe('short');
  });
});

describe('filterMenuItems', () => {
  const registry = createCommandRegistry(commands);
  const tree = buildCommandTree(ctx(), registry);
  const flat = tree.flatMap((g) => g.items);

  it('returns all visible items for an empty query', () => {
    expect(filterMenuItems(flat, '')).toHaveLength(flat.length);
    expect(filterMenuItems(flat, '   ')).toHaveLength(flat.length);
  });

  it('matches Chinese labels by substring (D27 中文按包含)', () => {
    const hit = filterMenuItems(flat, '润色');
    expect(hit.map((i) => i.id)).toEqual(['ai.polish']);
  });

  it('matches English labels case-insensitively (D27 英文不区分大小写)', () => {
    const registry2 = createCommandRegistry([cmd('edit.copy', 'edit', 'Copy', { shortcut: 'Ctrl+C' })]);
    const flat2 = buildCommandTree(ctx(), registry2).flatMap((g) => g.items);
    expect(filterMenuItems(flat2, 'copy').map((i) => i.id)).toEqual(['edit.copy']);
    expect(filterMenuItems(flat2, 'COPY').map((i) => i.id)).toEqual(['edit.copy']);
  });

  it('matches shortcut letters (D27 快捷键字母)', () => {
    const registry2 = createCommandRegistry([cmd('edit.copy', 'edit', '复制', { shortcut: 'Ctrl+C' })]);
    const flat2 = buildCommandTree(ctx(), registry2).flatMap((g) => g.items);
    expect(filterMenuItems(flat2, 'ctrl+c').map((i) => i.id)).toEqual(['edit.copy']);
  });

  it('excludes hidden items from search (D27 仅当前可见命令)', () => {
    const registry2 = createCommandRegistry([
      cmd('ai.polish', 'ai', '润色…', {
        when: () => ({ available: false, hidden: true, reason: 'AI 未就绪' }),
      }),
      cmd('edit.copy', 'edit', '复制'),
    ]);
    const flat2 = buildCommandTree(ctx(), registry2).flatMap((g) => g.items);
    expect(filterMenuItems(flat2, '润色')).toEqual([]);
  });
});
