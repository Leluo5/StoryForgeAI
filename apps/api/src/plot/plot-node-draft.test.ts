import { describe, expect, it } from 'vitest';
import { pickDraftAnchorTarget, renderPlotNodeDraftPromptBlock } from './plot-node-draft';

// W17 T08 节点到正文纯函数测试（无数据库）：上下文渲染 + 接受后锚点段落挑选。

function doc(blocks: Array<{ pid?: string; text: string }>) {
  return {
    type: 'doc',
    content: blocks.map((block) => ({
      type: 'paragraph',
      ...(block.pid ? { attrs: { pid: block.pid } } : {}),
      content: block.text ? [{ type: 'text', text: block.text }] : []
    }))
  };
}

function summary(overrides: Record<string, unknown> = {}) {
  return {
    plot_node_draft: {
      node: {
        id: crypto.randomUUID(),
        title: '雨夜追踪',
        summary: '主角追查失踪案',
        content: '节点正文'
      },
      preceding: [
        { id: crypto.randomUUID(), title: '开端', summary: '主角接到委托' },
        { id: crypto.randomUUID(), title: '线索', summary: null }
      ],
      characters: [{ character_id: crypto.randomUUID(), name: '沈砚', one_line: '冷静的捕快' }],
      ...overrides
    }
  };
}

describe('renderPlotNodeDraftPromptBlock', () => {
  it('渲染节点、前置剧情与归属角色，缺失或畸形返回空串', () => {
    const block = renderPlotNodeDraftPromptBlock(summary());
    expect(block).toContain('【本章剧情节点】雨夜追踪');
    expect(block).toContain('概要：主角追查失踪案');
    expect(block).toContain('1. 开端：主角接到委托');
    expect(block).toContain('2. 线索');
    expect(block).toContain('- 沈砚：冷静的捕快');

    expect(renderPlotNodeDraftPromptBlock({})).toBe('');
    expect(renderPlotNodeDraftPromptBlock(null)).toBe('');
    expect(renderPlotNodeDraftPromptBlock({ plot_node_draft: { node: {} } })).toBe('');
  });

  it('概要为空时回退节点正文并截断，普通章节任务无该键不影响', () => {
    const input = summary();
    const context = input.plot_node_draft as { node: { summary: string | null }; preceding: unknown[]; characters: unknown[] };
    context.node.summary = null;
    context.preceding = [];
    context.characters = [];
    const block = renderPlotNodeDraftPromptBlock(input);
    expect(block).toContain('概要：节点正文');
    expect(block).not.toContain('【前置剧情】');
    expect(renderPlotNodeDraftPromptBlock({ tool: 'continue' })).toBe('');
  });
});

describe('pickDraftAnchorTarget', () => {
  it('优先取新增段落，其次取文本变化段落', () => {
    const before = doc([{ pid: 'p1', text: '旧文' }]);
    const added = doc([{ pid: 'p1', text: '旧文' }, { pid: 'p2', text: 'AI 续写' }]);
    expect(pickDraftAnchorTarget(before, added)).toEqual({ paragraph_pid: 'p2', excerpt: 'AI 续写' });

    const modified = doc([{ pid: 'p1', text: '改写后的正文' }]);
    expect(pickDraftAnchorTarget(before, modified)).toEqual({ paragraph_pid: 'p1', excerpt: '改写后的正文' });
  });

  it('无正文变化返回 null（拒绝 / 占位接受无副作用）', () => {
    const before = doc([{ pid: 'p1', text: '正文' }]);
    expect(pickDraftAnchorTarget(before, doc([{ pid: 'p1', text: '正文' }]))).toBeNull();
    expect(pickDraftAnchorTarget(before, before)).toBeNull();
  });

  it('无 pid 的块不参与锚定，excerpt 截断 120 字', () => {
    expect(pickDraftAnchorTarget(doc([{ text: '无 pid' }]), doc([{ text: '无 pid 新块' }]))).toBeNull();

    const long = '长'.repeat(200);
    const target = pickDraftAnchorTarget(doc([]), doc([{ pid: 'p9', text: long }]));
    expect(target?.paragraph_pid).toBe('p9');
    expect(target?.excerpt).toHaveLength(120);
  });
});
