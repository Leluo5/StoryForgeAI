import { describe, expect, it } from 'vitest';
import { createCommandRegistry } from '../commands/registry';
import { buildCommandTree } from '../commands/tree';
import type { CommandId, EditorCommand, EditorCommandContext, MenuItemModel, SelectionMetadata } from '../types';
import {
  MAX_RECOMMENDATIONS_PER_GROUP,
  RECOMMENDATIONS_BY_KIND,
  createSelectionRecommendationCommands,
  recommendationsForKind,
} from './recommendations';

// ───────────── M3c-14 T02：推荐插入分组、上限、去重与主组不重排（SEL-02/SEL-04） ─────────────

function ctx(overrides: Partial<EditorCommandContext> = {}): EditorCommandContext {
  return {
    snapshot: { from: 10, to: 40, text: '“你来了。”他说。', baseVersion: 3 },
    readonly: false,
    saveState: 'saved',
    aiTaskRunning: false,
    capabilities: { knowledge: true, recommend: true, roleMarks: true, aiMenu: true },
    params: {},
    ...overrides,
  };
}

function selection(overrides: Partial<SelectionMetadata> = {}): SelectionMetadata {
  return { kind: 'dialogue', confidence: 0.8, entities: [], recommendations: [], ...overrides };
}

function cmd(id: string, group: EditorCommand['group'], extra: Partial<EditorCommand> = {}): EditorCommand {
  return { id: id as CommandId, label: id, group, run: () => true, ...extra };
}

/** 既有主组命令（模拟 M-Ed-1/2 现状顺序） */
const BASE_COMMANDS: EditorCommand[] = [
  cmd('comment.add', 'annotate', { label: '添加评论' }),
  cmd('ai.polish', 'ai', { label: '润色…' }),
  cmd('ai.rewrite', 'ai', { label: '改写…' }),
  cmd('knowledge.search', 'knowledge', { label: '搜索知识库' }),
  cmd('edit.cut', 'edit', { label: '剪切' }),
  cmd('export.copyMarkdown', 'export', { label: '复制为 Markdown' }),
];

const registry = createCommandRegistry([...BASE_COMMANDS, ...createSelectionRecommendationCommands()]);

function groupItems(groups: ReturnType<typeof buildCommandTree>, id: string): readonly MenuItemModel[] {
  return groups.find((group) => group.id === id)?.items ?? [];
}

describe('推荐映射表', () => {
  it('五类语义各自映射到对应组（每组 ≤2）', () => {
    expect(RECOMMENDATIONS_BY_KIND.dialogue).toEqual(['selection.tone', 'selection.subtext']);
    expect(RECOMMENDATIONS_BY_KIND['cross-block']).toEqual(['selection.splitBlocks', 'selection.mergeBlocks']);
    for (const ids of Object.values(RECOMMENDATIONS_BY_KIND)) {
      expect(ids.length).toBeLessThanOrEqual(MAX_RECOMMENDATIONS_PER_GROUP);
    }
    expect(recommendationsForKind(null)).toEqual([]);
  });
});

describe('buildCommandTree 插入推荐项', () => {
  it('无 selection 元数据时不出现任何推荐项（SEL-04 回现状）', () => {
    const groups = buildCommandTree(ctx(), registry);
    const all = groups.flatMap((group) => group.items);
    expect(all.some((item) => item.recommended)).toBe(false);
    expect(all.map((item) => item.id)).toEqual(BASE_COMMANDS.map((command) => command.id));
  });

  it('推荐项追加在所属组末尾，主组顺序与数量不变（SEL-02）', () => {
    const base = buildCommandTree(ctx(), registry);
    const enabled = buildCommandTree(
      ctx({ selection: selection({ recommendations: ['selection.tone', 'selection.subtext'] }) }),
      registry
    );

    // AI 组：既有两项顺序不变，推荐两项紧随其后
    expect(groupItems(enabled, 'ai').map((item) => item.id)).toEqual([
      'ai.polish',
      'ai.rewrite',
      'selection.tone',
      'selection.subtext',
    ]);
    expect(groupItems(enabled, 'ai').slice(0, 2)).toEqual(groupItems(base, 'ai').slice(0, 2));

    // 其它组逐项一致（不重排、不新增）
    for (const groupId of ['annotate', 'knowledge', 'edit', 'export'] as const) {
      expect(groupItems(enabled, groupId).map((item) => item.id)).toEqual(
        groupItems(base, groupId).map((item) => item.id)
      );
    }
  });

  it('推荐项带「推荐」标记，既有项不带', () => {
    const groups = buildCommandTree(ctx({ selection: selection({ recommendations: ['selection.tone'] }) }), registry);
    const items = groupItems(groups, 'ai');
    expect(items.find((item) => item.id === 'selection.tone')?.recommended).toBe(true);
    expect(items.find((item) => item.id === 'ai.polish')?.recommended).toBeUndefined();
  });

  it('只渲染本次推荐集合内的命令（未列入的语义推荐保持 hidden）', () => {
    const groups = buildCommandTree(ctx({ selection: selection({ recommendations: ['selection.tone'] }) }), registry);
    const ids = groups.flatMap((group) => group.items.map((item) => item.id));
    expect(ids).toContain('selection.tone');
    expect(ids).not.toContain('selection.subtext');
  });

  it('只读时禁用项不进推荐（不挤占主组，02 §4.2）', () => {
    const groups = buildCommandTree(
      ctx({ readonly: true, selection: selection({ recommendations: ['selection.tone', 'selection.subtext'] }) }),
      registry
    );
    expect(groupItems(groups, 'ai').some((item) => item.recommended)).toBe(false);
    expect(groupItems(groups, 'ai').map((item) => item.id)).toEqual(['ai.polish', 'ai.rewrite']);
  });

  it('同一组推荐项超过上限时只保留前 2 条', () => {
    const extra = createCommandRegistry([
      ...BASE_COMMANDS,
      cmd('selection.tone', 'ai', { recommended: true }),
      cmd('selection.subtext', 'ai', { recommended: true }),
      cmd('selection.senses', 'ai', { recommended: true }),
      cmd('selection.tighten', 'ai', { recommended: true }),
    ]);
    const groups = buildCommandTree(
      ctx({ selection: selection({ recommendations: ['selection.tone', 'selection.subtext', 'selection.senses', 'selection.tighten'] }) }),
      extra
    );
    const recommended = groupItems(groups, 'ai').filter((item) => item.recommended);
    expect(recommended.map((item) => item.id)).toEqual(['selection.tone', 'selection.subtext']);
  });

  it('实体动作落在知识与角色组，紧邻既有知识命令之后', () => {
    const entityRegistry = createCommandRegistry([
      ...BASE_COMMANDS,
      cmd('character.openCard', 'knowledge', { recommended: true, label: '打开角色卡' }),
      cmd('character.relations', 'knowledge', { recommended: true, label: '查关系' }),
    ]);
    const groups = buildCommandTree(
      ctx({ selection: selection({ kind: 'character-name', confidence: 0.95, recommendations: ['character.openCard', 'character.relations'] }) }),
      entityRegistry
    );
    expect(groupItems(groups, 'knowledge').map((item) => item.id)).toEqual([
      'knowledge.search',
      'character.openCard',
      'character.relations',
    ]);
  });
});
