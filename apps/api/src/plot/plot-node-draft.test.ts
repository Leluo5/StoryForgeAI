import { describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import {
  blockTextByPid,
  collectBlockPids,
  draftAnchorExcerpt,
  pickDraftAnchorPid,
  renderPlotNodeDraftPromptBlock
} from './plot-node-draft';

// W17 T08 节点起草锚点纯规则：段落集合、段首摘要、接受后锚点挑选。

const pid = () => randomUUID();

function paragraph(paragraphPid: string | null, text: string) {
  return {
    type: 'paragraph',
    attrs: paragraphPid ? { pid: paragraphPid } : {},
    content: text ? [{ type: 'text', text }] : []
  };
}

describe('plot node draft anchor rules (W17 T08)', () => {
  it('collects block pids in document order and ignores inline nodes', () => {
    const first = pid();
    const second = pid();
    const document = {
      type: 'doc',
      content: [
        paragraph(first, '第一段'),
        { type: 'blockquote', content: [paragraph(second, '引用段')] },
        { type: 'paragraph', content: [{ type: 'text', text: '无 pid 段' }] }
      ]
    };
    expect(collectBlockPids(document)).toEqual([first, second]);
    expect(collectBlockPids({ type: 'doc', content: [] })).toEqual([]);
    expect(collectBlockPids(null)).toEqual([]);
  });

  it('extracts paragraph text by pid and normalizes excerpt', () => {
    const first = pid();
    const document = {
      type: 'doc',
      content: [
        paragraph(first, '  林远\n走进雾都旅馆  '),
        { type: 'heading', attrs: { pid: pid() }, content: [{ type: 'text', text: '标题' }] }
      ]
    };
    expect(blockTextByPid(document, first)).toBe('林远\n走进雾都旅馆');
    expect(blockTextByPid(document, pid())).toBe('');
    expect(draftAnchorExcerpt('  林远\n\n走进   雾都旅馆 ')).toBe('林远 走进 雾都旅馆');
    expect(draftAnchorExcerpt('字'.repeat(200))).toHaveLength(120);
  });

  it('prefers the explicit paragraph, then the first new paragraph, then the first paragraph', () => {
    const kept = pid();
    const added = pid();
    const other = pid();
    expect(pickDraftAnchorPid([kept], [kept, added], added)).toBe(added);
    // 显式指定但文档中不存在 → 回退到新增段落
    expect(pickDraftAnchorPid([kept], [kept, added], other)).toBe(added);
    expect(pickDraftAnchorPid([], [kept, added])).toBe(kept);
    expect(pickDraftAnchorPid([kept, added], [kept, added])).toBe(kept);
    expect(pickDraftAnchorPid([], [])).toBeNull();
  });
});

describe('plot node draft prompt context (W17 T08)', () => {
  const nodeId = randomUUID();
  const precedingId = randomUUID();
  const characterId = randomUUID();

  function summary(overrides: Record<string, unknown> = {}) {
    return {
      plot_node_draft: {
        version: 1,
        node_id: nodeId,
        node_title: '初遇',
        node_summary: '主角在旅馆初遇线人',
        preceding_node_ids: [precedingId],
        character_ids: [characterId],
        node_content: '节点正文',
        preceding: [{ node_id: precedingId, title: '开端', summary: '主角登场' }],
        characters: [{ character_id: characterId, name: '林远', one_line: '侦探' }],
        ...overrides
      }
    };
  }

  it('renders Chinese context for plot node draft tasks', () => {
    expect(renderPlotNodeDraftPromptBlock(summary())).toBe(
      [
        '【本章剧情节点】初遇',
        '概要：主角在旅馆初遇线人',
        '【前置剧情】',
        '1. 开端：主角登场',
        '【归属角色】',
        '- 林远：侦探'
      ].join('\n')
    );
  });

  it('falls back to node content and tolerates empty snapshot lists', () => {
    const block = renderPlotNodeDraftPromptBlock(
      summary({
        node_summary: null,
        node_content: '没有概要时用正文兜底',
        preceding: [],
        characters: []
      })
    );
    expect(block).toBe(['【本章剧情节点】初遇', '概要：没有概要时用正文兜底'].join('\n'));
  });

  it('returns an empty block for legacy tasks without snapshot fields', () => {
    const legacy = {
      plot_node_draft: {
        version: 1,
        node_id: nodeId,
        node_title: '初遇',
        node_summary: null,
        preceding_node_ids: [],
        character_ids: []
      }
    };
    expect(renderPlotNodeDraftPromptBlock(legacy)).toBe('');
    expect(renderPlotNodeDraftPromptBlock(null)).toBe('');
    expect(renderPlotNodeDraftPromptBlock({ plot_node_draft: { node_id: nodeId } })).toBe('');
  });
});
