import { describe, it, expect } from 'vitest';
import type { EditorCommandContext } from '../types';
import { createAiCommands } from './ai';
import { buildCommandContext } from './context';
import { createCommandRegistry } from './registry';
import { buildCommandTree } from './tree';

// ───────────────────────────── AI 组命令树（T23 + D25） ─────────────────────────────
// 覆盖：AI 组四项渲染、参数子菜单项与默认勾选、结果前置标签、aiMenu 关闭时整组为空。

const registry = createCommandRegistry(createAiCommands());

function contextWith(
  params: Record<string, { tone?: 'concise' | 'webnovel' | 'literary'; ratio?: number }> = {},
  aiMenu = true
): EditorCommandContext {
  const storage = {
    getItem: (key: string) => {
      const id = key.replace('editor.cmdParams.', '');
      return params[id] ? JSON.stringify(params[id]) : null;
    },
    setItem: () => undefined,
    removeItem: () => undefined,
  };
  return buildCommandContext(
    {
      snapshot: { from: 1, to: 8, text: '一段足够长的选区', baseVersion: 2 },
      readonly: false,
      saveState: 'saved',
      aiTaskRunning: false,
      capabilities: { knowledge: false, recommend: false, roleMarks: false, aiMenu },
    },
    storage
  );
}

function aiItems(ctx: EditorCommandContext) {
  return buildCommandTree(ctx, registry).find((group) => group.id === 'ai')?.items ?? [];
}

describe('AI 组命令树（T23）', () => {
  it('四项渲染：续写 / 润色 / 扩写·缩写 / 改写（condense 不单独出现）', () => {
    const items = aiItems(contextWith());
    expect(items.map((item) => item.id)).toEqual(['ai.continue', 'ai.polish', 'ai.expand', 'ai.rewrite']);
    expect(items.map((item) => item.label)).toEqual(['续写', '润色…', '扩写 / 缩写…', '改写…']);
  });

  it('润色子菜单：三种语气 + 恢复默认，默认勾选更网文', () => {
    const polish = aiItems(contextWith()).find((item) => item.id === 'ai.polish');
    expect(polish?.children?.map((child) => child.label)).toEqual(['更简洁', '更网文', '更文学', '恢复默认']);
    expect(polish?.children?.map((child) => child.checked)).toEqual([undefined, true, undefined, undefined]);
    expect(polish?.children?.every((child) => child.parentId === 'ai.polish')).toBe(true);
    expect(polish?.children?.map((child) => child.param)).toEqual([
      { tone: 'concise' }, { tone: 'webnovel' }, { tone: 'literary' }, {},
    ]);
  });

  it('改写子菜单默认勾选更文学；扩写/缩写子菜单默认勾选 2×', () => {
    const items = aiItems(contextWith());
    const rewrite = items.find((item) => item.id === 'ai.rewrite');
    expect(rewrite?.children?.find((child) => child.checked)?.label).toBe('更文学');

    const expand = items.find((item) => item.id === 'ai.expand');
    expect(expand?.children?.map((child) => child.label)).toEqual(['1.5×', '2×', '0.6×', '恢复默认']);
    expect(expand?.children?.find((child) => child.checked)?.label).toBe('2×');
    // 三个倍数都回到父命令执行（0.6 由命令内部改 mode）
    expect(expand?.children?.slice(0, 3).every((child) => child.parentId === 'ai.expand')).toBe(true);
  });

  it('结果前置：命中记忆时父项标签带参数并勾选记忆值', () => {
    const polish = aiItems(contextWith({ 'ai.polish': { tone: 'literary' } })).find((item) => item.id === 'ai.polish');
    expect(polish?.label).toBe('润色（更文学）');
    expect(polish?.children?.find((child) => child.checked)?.label).toBe('更文学');
    expect(polish?.defaultParam).toBe('{"tone":"literary"}');

    const expand = aiItems(contextWith({ 'ai.expand': { ratio: 0.6 } })).find((item) => item.id === 'ai.expand');
    expect(expand?.label).toBe('缩写（0.6×）');
    expect(expand?.children?.find((child) => child.checked)?.label).toBe('0.6×');
  });

  it('参数非法时回落中性标签（ratio 越界）', () => {
    const expand = aiItems(contextWith({ 'ai.expand': { ratio: 9 } })).find((item) => item.id === 'ai.expand');
    expect(expand?.label).toBe('扩写 / 缩写…');
  });

  it('aiMenu 关闭时 AI 组无可见项（C7）', () => {
    expect(aiItems(contextWith({}, false))).toEqual([]);
  });

  it('子项 id 唯一（父 id + 参数后缀）', () => {
    const items = aiItems(contextWith());
    const ids = items.flatMap((item) => [item.id, ...(item.children?.map((child) => child.id) ?? [])]);
    expect(new Set(ids).size).toBe(ids.length);
    expect(items.find((item) => item.id === 'ai.polish')?.children?.[1]?.id).toBe('ai.polish:tone:webnovel');
  });
});
