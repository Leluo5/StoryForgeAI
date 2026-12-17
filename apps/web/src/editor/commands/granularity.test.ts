import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CommandId, EditorCommand, EditorCommandContext } from '../types';
import {
  GRANULARITY_COMMAND_IDS,
  buildGranularityTree,
  createGranularityCommands,
  createGranularityRegistry,
  tagGranularity,
} from './granularity';
import { createCommandRegistry, createEditorCommandRegistry } from './registry';
import { buildCommandTree } from './tree';

// ───────────── M3c-14 T05：三种粒度命令组、冲突处理与跨粒度禁用（SEL-08） ─────────────

function ctx(overrides: Partial<EditorCommandContext> = {}): EditorCommandContext {
  return {
    snapshot: { from: 5, to: 25, text: '“你来了。”他说。', baseVersion: 1 },
    readonly: false,
    saveState: 'saved',
    aiTaskRunning: false,
    capabilities: { knowledge: true, recommend: true, roleMarks: true, aiMenu: true },
    params: {},
    ...overrides,
  };
}

function cmd(id: string, label = id): EditorCommand {
  return { id: id as CommandId, label, group: 'edit', run: () => true };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('createCommandRegistry 冲突策略', () => {
  it('默认保留首个（M-Ed-1 行为不变）', () => {
    const registry = createCommandRegistry([cmd('edit.copy', 'first'), cmd('edit.copy', 'second')]);
    expect(registry.get('edit.copy')?.label).toBe('first');
  });

  it('conflict:last 时后注册覆盖前注册，并开发态告警', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const registry = createCommandRegistry([cmd('edit.copy', 'first'), cmd('edit.copy', 'second')], { conflict: 'last' });
    expect(registry.get('edit.copy')?.label).toBe('second');
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it('byGranularity 把未标注的命令视为 paragraph（正文右键现状）', () => {
    const registry = createEditorCommandRegistry();
    const paragraph = registry.byGranularity('paragraph').map((command) => command.id);
    expect(paragraph).toContain('ai.polish');
    expect(paragraph).toContain('todo.add');
    expect(registry.byGranularity('chapter').map((command) => command.id)).toEqual([]);
  });
});

describe('createGranularityRegistry', () => {
  const registry = createGranularityRegistry();

  it('章节/节点副本按来源表登记，段落命令保持既有全集', () => {
    for (const granularity of ['chapter', 'node'] as const) {
      expect(new Set(registry.byGranularity(granularity).map((command) => command.id))).toEqual(
        new Set(GRANULARITY_COMMAND_IDS[granularity])
      );
    }
    // 未标注的既有命令视为段落粒度（正文右键现状）
    const paragraph = registry.byGranularity('paragraph').map((command) => command.id);
    for (const id of GRANULARITY_COMMAND_IDS.paragraph) expect(paragraph).toContain(id);
  });

  it('注册表无重复 id（冲突后注册覆盖，all() 保持唯一）', () => {
    const ids = registry.all().map((command) => command.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('章节/节点副本带粒度标记，且保留原命令实现', () => {
    const baseRegistry = createEditorCommandRegistry();
    const commands = createGranularityCommands(baseRegistry);
    const chapterExport = commands.find((command) => command.id === 'export.copyMarkdown');
    expect(chapterExport?.granularity).toBe('chapter');
    expect(chapterExport?.run).toBe(baseRegistry.get('export.copyMarkdown')?.run);
    expect(chapterExport?.label).toBe(baseRegistry.get('export.copyMarkdown')?.label);
  });
});

describe('buildGranularityTree', () => {
  const registry = createGranularityRegistry();

  it('段落粒度只出现段落命令组（与既有正文菜单同源）', () => {
    const paragraph = buildGranularityTree('paragraph', ctx(), registry);
    const ids = paragraph.flatMap((group) => group.items.map((item) => item.id));
    expect(new Set(ids)).toEqual(new Set(GRANULARITY_COMMAND_IDS.paragraph));
    // 与既有菜单同 id 同标签（同源执行）
    const normal = buildCommandTree(ctx(), createEditorCommandRegistry());
    const normalLabels = new Map(normal.flatMap((group) => group.items.map((item) => [item.id, item.label] as const)));
    for (const group of paragraph) {
      for (const item of group.items) expect(item.label).toBe(normalLabels.get(item.id));
    }
  });

  it('章节粒度只出现章节命令组', () => {
    const groups = buildGranularityTree('chapter', ctx({ granularity: 'chapter' }), registry);
    const ids = groups.flatMap((group) => group.items.map((item) => item.id));
    expect(new Set(ids)).toEqual(new Set(GRANULARITY_COMMAND_IDS.chapter));
    expect(ids).not.toContain('ai.polish');
  });

  it('剧情节点粒度只出现节点命令组（宿主提供剧情树与段落 pid）', () => {
    const block = { attrs: { pid: 'pid-1' }, textContent: '段落正文' };
    const view = {
      state: { selection: { $from: { depth: 1, node: () => block } } },
      dispatch: vi.fn()
    };
    const groups = buildGranularityTree(
      'node',
      ctx({
        granularity: 'node',
        host: {
          view: view as never,
          workId: 'work-1',
          chapterId: 'chapter-1',
          openCommentComposer: vi.fn(),
          showToast: vi.fn(),
          clipboard: { writeText: vi.fn(async () => undefined), readText: vi.fn(async () => '') },
          plotAnchorAvailable: true,
          openPlotAnchorComposer: vi.fn(),
          openPlotNodeRefs: vi.fn()
        }
      }),
      registry
    );
    const ids = groups.flatMap((group) => group.items.map((item) => item.id));
    expect(new Set(ids)).toEqual(new Set(GRANULARITY_COMMAND_IDS.node));
  });

  it('同一命令跨粒度明确禁用：章节副本在段落上下文 hidden', () => {
    const chapterExport = registry.get('export.copyMarkdown');
    expect(chapterExport?.when?.(ctx({ granularity: 'paragraph' }))).toEqual({ available: false, hidden: true });
    // 章节上下文才可用
    expect(chapterExport?.when?.(ctx({ granularity: 'chapter' }))).toEqual({ available: true });
  });

  it('禁用矩阵继续生效：只读时命令仍在，但 aria-disabled（给出原因）', () => {
    const groups = buildGranularityTree('chapter', ctx({ granularity: 'chapter', readonly: true }), registry);
    const items = groups.flatMap((group) => group.items);
    expect(items.length).toBeGreaterThan(0);
    expect(items.every((item) => item.available === false && item.reason)).toBe(true);
  });

  it('tagGranularity 不改写命令 id 与执行体（同源执行）', () => {
    const base = createEditorCommandRegistry().get('plot.refs')!;
    const tagged = tagGranularity(base, 'node');
    expect(tagged.id).toBe(base.id);
    expect(tagged.run).toBe(base.run);
    expect(tagged.when?.(ctx({ granularity: 'paragraph' }))).toEqual({ available: false, hidden: true });
  });
});
