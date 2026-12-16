import { describe, expect, it } from 'vitest';
import {
  bigramDice,
  computeGenerationDiff,
  normalizeForMatch,
  scoreNodeSimilarity,
  type PlotDiffExistingNode
} from './plot-diff';

// W17 T04 差异解析与节点匹配纯规则单测（剧情强化设计 §3.1）
// 覆盖：标题完全相同 / 来源章节相同 / 全局相似度兜底 / 阈值以下判新增 / 待删只取区间锚点。

const base = {
  added: [],
  modified: [],
  removed: []
};

function existing(overrides: Partial<PlotDiffExistingNode> & { id: string; title: string }): PlotDiffExistingNode {
  return {
    summary: null,
    content: '',
    sibling_order: 0,
    ...overrides
  };
}

describe('plot diff similarity', () => {
  it('归一化去标点与空白，bigram Dice 对近似标题给出高分', () => {
    expect(normalizeForMatch(' 雨夜·追踪 ')).toBe('雨夜追踪');
    expect(bigramDice('雨夜追踪', '雨夜追踪')).toBe(1);
    expect(bigramDice('', '雨夜')).toBe(0);
    const score = scoreNodeSimilarity(
      { title: '破庙相遇记', content: '李四在破庙遇到张三并拔剑' },
      existing({ id: 'n1', title: '破庙相遇', content: '李四在破庙遇到张三并拔剑' })
    );
    expect(score).toBeGreaterThan(0.9);
  });
});

describe('computeGenerationDiff', () => {
  it('标题完全相同视为同一节点，仅内容不同判修改', () => {
    const result = computeGenerationDiff({
      nodes: [{ title: '雨夜追踪', summary: null, content: '新的正文', parent_index: null }],
      existing: [existing({ id: 'node-a', title: '雨夜追踪', content: '旧的正文' })],
      nodeChapters: new Map(),
      rangeChapterIds: new Set(['ch-1'])
    });
    expect(result.added).toHaveLength(0);
    expect(result.removed).toHaveLength(0);
    expect(result.modified).toHaveLength(1);
    const item = result.modified[0]!;
    expect(item.id).toBe('mod-node-a');
    expect(item.matched_node_id).toBe('node-a');
    expect(item.match_reason).toBe('title');
    expect(item.match_score).toBe(1);
    expect(item.changed_fields).toEqual(['content']);
  });

  it('来源章节相同且文本相似度达标判为同一节点（match_reason=chapter）', () => {
    const node = existing({ id: 'node-b', title: '破庙相遇', content: '李四在破庙遇到张三并拔剑' });
    const result = computeGenerationDiff({
      nodes: [{ title: '破庙相遇记', summary: null, content: '李四在破庙遇到张三并拔剑', parent_index: null }],
      existing: [node],
      nodeChapters: new Map([['node-b', new Set(['ch-1'])]]),
      rangeChapterIds: new Set(['ch-1'])
    });
    expect(result.added).toHaveLength(0);
    expect(result.modified).toHaveLength(1);
    expect(result.modified[0]!.match_reason).toBe('chapter');
    expect(result.modified[0]!.changed_fields).toEqual(['title']);
  });

  it('锚点在区间外时退化为全局相似度匹配（match_reason=similarity）', () => {
    const node = existing({ id: 'node-c', title: '破庙相遇', content: '李四在破庙遇到张三并拔剑' });
    const result = computeGenerationDiff({
      nodes: [{ title: '破庙相遇记', summary: null, content: '李四在破庙遇到张三并拔剑', parent_index: null }],
      existing: [node],
      nodeChapters: new Map([['node-c', new Set(['ch-9'])]]),
      rangeChapterIds: new Set(['ch-1'])
    });
    expect(result.modified).toHaveLength(1);
    expect(result.modified[0]!.match_reason).toBe('similarity');
    // 区间外节点不进入待删
    expect(result.removed).toHaveLength(0);
  });

  it('相似度低于阈值判新增；区间内未命中节点进待删，无锚点节点不进待删', () => {
    const result = computeGenerationDiff({
      nodes: [{ title: '夜宴设局', summary: null, content: '王五在府中设宴', parent_index: null }],
      existing: [
        existing({ id: 'node-d', title: '城门口', content: '张三独自离城' }),
        existing({ id: 'manual', title: '手工节点', content: '作者手工记录', sibling_order: 1 })
      ],
      nodeChapters: new Map([['node-d', new Set(['ch-1'])]]),
      rangeChapterIds: new Set(['ch-1'])
    });
    expect(result.added).toHaveLength(1);
    expect(result.added[0]!.id).toBe('add-0');
    expect(result.removed.map((item) => item.id)).toEqual(['del-node-d']);
    expect(result.removed[0]!.matched_node_id).toBe('node-d');
  });

  it('内容完全一致时不产生差异项', () => {
    const result = computeGenerationDiff({
      nodes: [{ title: '雨夜追踪', summary: '同一概要', content: '同一正文', parent_index: null }],
      existing: [existing({ id: 'node-e', title: '雨夜追踪', summary: '同一概要', content: '同一正文' })],
      nodeChapters: new Map([['node-e', new Set(['ch-1'])]]),
      rangeChapterIds: new Set(['ch-1'])
    });
    expect(result).toEqual(base);
  });

  it('新增节点保留父子链：批内父项用 parent_item_id，命中未变节点用 parent_node_id', () => {
    const result = computeGenerationDiff({
      nodes: [
        { title: '新节点甲', summary: null, content: '甲', parent_index: null },
        { title: '新节点乙', summary: null, content: '乙', parent_index: 0 },
        { title: '旧节点', summary: null, content: '旧内容', parent_index: null },
        { title: '新节点丙', summary: null, content: '丙', parent_index: 2 }
      ],
      existing: [existing({ id: 'node-old', title: '旧节点', content: '旧内容' })],
      nodeChapters: new Map(),
      rangeChapterIds: new Set()
    });
    expect(result.added.map((item) => item.id)).toEqual(['add-0', 'add-1', 'add-3']);
    expect(result.added[0]!.parent_item_id).toBeNull();
    expect(result.added[0]!.parent_node_id).toBeNull();
    expect(result.added[1]!.parent_item_id).toBe('add-0');
    expect(result.added[2]!.parent_item_id).toBeNull();
    expect(result.added[2]!.parent_node_id).toBe('node-old');
    expect(result.modified).toHaveLength(0);
  });

  it('同标题多候选时按正文相似度与兄弟序稳定选择', () => {
    const result = computeGenerationDiff({
      nodes: [{ title: '对峙', summary: null, content: '雨夜长街的对峙', parent_index: null }],
      existing: [
        existing({ id: 'node-f1', title: '对峙', content: '清晨渡口的别离', sibling_order: 0 }),
        existing({ id: 'node-f2', title: '对峙', content: '雨夜长街的对峙续写', sibling_order: 1 })
      ],
      nodeChapters: new Map(),
      rangeChapterIds: new Set()
    });
    expect(result.modified).toHaveLength(1);
    expect(result.modified[0]!.matched_node_id).toBe('node-f2');
  });
});
