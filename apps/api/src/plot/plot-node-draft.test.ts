import { describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import {
  blockTextByPid,
  collectBlockPids,
  draftAnchorExcerpt,
  pickDraftAnchorPid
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
