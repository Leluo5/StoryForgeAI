import { describe, expect, it, vi } from 'vitest';
import {
  bindChapterGranularityMenu,
  bindPlotNodeGranularityMenu,
  buildGranularityMenu,
  createChapterGranularityCommands,
  createGranularityRegistry,
  createParagraphGranularityCommands,
  createPlotNodeGranularityCommands,
  type GranularityCommand
} from './granularity';

function command(overrides: Partial<GranularityCommand> & Pick<GranularityCommand, 'id' | 'granularity'>): GranularityCommand {
  return {
    label: overrides.id,
    cost: 'short',
    run: () => undefined,
    ...overrides
  };
}

describe('W22 粒度注册表', () => {
  it('按粒度分组：段落 / 章节各返回自己的命令组', () => {
    const registry = createGranularityRegistry([
      command({ id: 'a', granularity: 'chapter' }),
      command({ id: 'b', granularity: 'paragraph' }),
      command({ id: 'c', granularity: 'chapter' })
    ]);
    expect(registry.byGranularity('chapter').map((item) => item.id)).toEqual(['a', 'c']);
    expect(registry.byGranularity('paragraph').map((item) => item.id)).toEqual(['b']);
    // 未注册的粒度返回空（剧情节点右键未接线时不臆造动作）
    expect(registry.byGranularity('plotNode')).toEqual([]);
  });

  it('冲突时后注册覆盖前注册（设计 §4.1，与选择级「保留首个」不同）', () => {
    const first = command({ id: 'dup', granularity: 'chapter', label: '旧' });
    const second = command({ id: 'dup', granularity: 'chapter', label: '新' });
    const registry = createGranularityRegistry([first, second]);
    expect(registry.get('dup')).toBe(second);
    expect(registry.all()).toHaveLength(1);
  });

  it('when 为 false 的项禁用而非隐藏（读屏仍可知道能力存在）', () => {
    const registry = createGranularityRegistry([
      command({ id: 'on', granularity: 'chapter' }),
      command({ id: 'off', granularity: 'chapter', when: () => false })
    ]);
    expect(buildGranularityMenu(registry, 'chapter')).toEqual([
      { id: 'on', label: 'on', cost: 'short', disabled: false, run: expect.any(Function) },
      { id: 'off', label: 'off', cost: 'short', disabled: true, run: expect.any(Function) }
    ]);
  });

  it('章节组：继续写 / 一致性检查（中）/ 导出（短）/ 批量重命名（短），缺宿主时禁用', () => {
    const checkConsistency = vi.fn();
    const registry = createGranularityRegistry(
      createChapterGranularityCommands({ checkConsistency })
    );
    const items = buildGranularityMenu(registry, 'chapter');
    expect(items.map((item) => [item.label, item.cost, item.disabled])).toEqual([
      ['从上次位置继续', 'short', true],
      ['一致性检查（本章）', 'medium', false],
      ['导出章节 Markdown', 'short', true],
      ['批量重命名', 'short', true]
    ]);
  });

  it('有本机记录时「从上次位置继续」可用并绑定章节', () => {
    const resumeChapter = vi.fn();
    const items = bindChapterGranularityMenu({ resumeChapter }, 'chapter-9');
    const item = items.find((entry) => entry.id === 'chapter.resume')!;
    expect(item).toMatchObject({ disabled: false, cost: 'short' });
    item.run();
    expect(resumeChapter).toHaveBeenCalledWith('chapter-9');
  });

  it('bindChapterGranularityMenu 把命令绑定到具体章节（右键时才构造）', () => {
    const checkConsistency = vi.fn();
    const items = bindChapterGranularityMenu({ checkConsistency }, 'chapter-9');
    items.find((item) => item.id === 'chapter.checkConsistency')!.run();
    expect(checkConsistency).toHaveBeenCalledWith('chapter-9');
  });

  it('章节导出接线后可用，并按章节 id 调用宿主', () => {
    const exportChapter = vi.fn();
    const items = buildGranularityMenu(
      createGranularityRegistry(createChapterGranularityCommands({ exportChapter })),
      'chapter'
    );
    expect(items.find((item) => item.id === 'chapter.export')).toMatchObject({ disabled: false, cost: 'short' });
    bindChapterGranularityMenu({ exportChapter }, 'chapter-1')
      .find((item) => item.id === 'chapter.export')!
      .run();
    expect(exportChapter).toHaveBeenCalledWith('chapter-1');
  });

  it('剧情节点组：推衍起点/起草本章/查看锚点，缺宿主时禁用', () => {
    const items = buildGranularityMenu(
      createGranularityRegistry(createPlotNodeGranularityCommands({})),
      'plotNode'
    );
    expect(items.map((item) => [item.label, item.cost, item.disabled])).toEqual([
      ['作为推衍起点', 'short', true],
      ['起草本章', 'long', true],
      ['查看锚点', 'short', true]
    ]);
  });

  it('bindPlotNodeGranularityMenu 把命令绑定到具体节点', () => {
    const startDerivation = vi.fn();
    const draftChapter = vi.fn();
    const viewAnchors = vi.fn();
    const items = bindPlotNodeGranularityMenu(
      { startDerivation, draftChapter, viewAnchors },
      'node-7'
    );
    expect(items.every((item) => item.disabled === false)).toBe(true);
    for (const item of items) item.run();
    expect(startDerivation).toHaveBeenCalledWith('node-7');
    expect(draftChapter).toHaveBeenCalledWith('node-7');
    expect(viewAnchors).toHaveBeenCalledWith('node-7');
  });

  it('段落组：润色/扩写/改写为中，加待办为短（本地动作）', () => {
    const items = buildGranularityMenu(
      createGranularityRegistry(createParagraphGranularityCommands({ polish: () => undefined })),
      'paragraph'
    );
    expect(items.map((item) => [item.id, item.cost, item.disabled])).toEqual([
      ['edit.polish', 'medium', false],
      ['edit.expand', 'medium', true],
      ['edit.rewrite', 'medium', true],
      ['edit.addTodo', 'short', true]
    ]);
  });

  it('同一命令在不同粒度注册互不影响', () => {
    const registry = createGranularityRegistry([
      command({ id: 'shared', granularity: 'selection', cost: 'medium' }),
      command({ id: 'shared', granularity: 'paragraph', cost: 'short' })
    ]);
    expect(registry.get('shared')!.cost).toBe('short');
    expect(registry.byGranularity('selection')).toHaveLength(0);
  });
});
