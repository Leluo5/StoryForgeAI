import { describe, expect, it } from 'vitest';
import type { PlotTextAnchor, ProseMirrorNode } from '@storyforge/contracts';
import { anchorExcerpt, chapterLabel, collectParagraphs, groupAnchorsByChapter, nodeText } from './plot-anchor';

const pidA = '11111111-1111-4111-8111-111111111111';
const pidB = '22222222-2222-4222-8222-222222222222';

function paragraph(pid: string, text: string): ProseMirrorNode {
  return { type: 'paragraph', attrs: { pid }, content: text ? [{ type: 'text', text }] : [] };
}

function anchor(overrides: Partial<PlotTextAnchor> & Pick<PlotTextAnchor, 'id' | 'chapter_id' | 'paragraph_pid'>): PlotTextAnchor {
  return {
    node_id: '33333333-3333-4333-8333-333333333333',
    excerpt: '摘要',
    status: 'active',
    invalid_reason: null,
    // 契约新增来源字段（缺省 manual，旧响应兼容）
    source: 'manual',
    created_at: new Date().toISOString(),
    ...overrides
  };
}

describe('plot-anchor 纯函数', () => {
  it('收集顶层段落/标题并拼接文本，忽略无 pid 块与内联节点', () => {
    const document: ProseMirrorNode = {
      type: 'doc',
      content: [
        { type: 'heading', attrs: { pid: pidA, level: 2 }, content: [{ type: 'text', text: '小标题' }] },
        paragraph(pidB, '正文一'),
        { type: 'paragraph', attrs: {}, content: [{ type: 'text', text: '无 pid' }] },
        { type: 'blockquote', content: [paragraph('44444444-4444-4444-8444-444444444444', '引用')] }
      ]
    };
    expect(collectParagraphs(document)).toEqual([
      { pid: pidA, text: '小标题' },
      { pid: pidB, text: '正文一' }
    ]);
  });

  it('摘要压缩空白并截断到 120 字', () => {
    expect(anchorExcerpt('  第一段   正文 ')).toBe('第一段 正文');
    const long = '字'.repeat(200);
    const excerpt = anchorExcerpt(long);
    expect(excerpt.length).toBe(120);
    expect(excerpt.endsWith('…')).toBe(true);
  });

  it('按章节分组保持出现顺序', () => {
    const groups = groupAnchorsByChapter([
      anchor({ id: 'a1', chapter_id: 'c1', paragraph_pid: pidA }),
      anchor({ id: 'a2', chapter_id: 'c2', paragraph_pid: pidB }),
      anchor({ id: 'a3', chapter_id: 'c1', paragraph_pid: pidB })
    ]);
    expect(groups.map((group) => group.chapterId)).toEqual(['c1', 'c2']);
    expect(groups[0]!.anchors.map((item) => item.id)).toEqual(['a1', 'a3']);
  });

  it('章节标题缺失时回退短 id', () => {
    expect(chapterLabel([{ id: 'c1', title: '第一章' }], 'c1')).toBe('第一章');
    expect(chapterLabel([], '12345678-aaaa')).toBe('章节 12345678');
  });

  it('nodeText 递归拼接文本节点', () => {
    expect(nodeText({ type: 'doc', content: [{ type: 'text', text: '甲' }, { type: 'doc', content: [{ type: 'text', text: '乙' }] }] }))
      .toBe('甲乙');
  });
});
