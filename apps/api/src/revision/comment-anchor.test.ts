import { describe, expect, it } from 'vitest';
import type { CommentAnchor } from '@storyforge/contracts';
import { buildDocumentTextIndex, resolveCommentAnchor } from './comment-anchor';

function paragraph(text: string): Record<string, unknown> {
  return { type: 'paragraph', content: [{ type: 'text', text }] };
}
function doc(...texts: string[]): Record<string, unknown> {
  return { type: 'doc', content: texts.map(paragraph) };
}
function anchor(text: string, overrides: Partial<CommentAnchor> = {}): CommentAnchor {
  return {
    start: 0,
    end: Math.max(1, text.length),
    original_text: text,
    before_text: '',
    after_text: '',
    version: 0,
    ...overrides
  };
}

describe('comment anchor relocation (pure)', () => {
  it('builds a text index aligned with ProseMirror document positions', () => {
    const index = buildDocumentTextIndex(doc('第一段', '第二段'));
    expect(index.text).toBe('第一段\n第二段');
    // 段落内文字从文档位置 1 开始；段落之间以 -1 占位分隔
    expect(index.positions.slice(0, 3)).toEqual([1, 2, 3]);
    expect(index.positions[3]).toBe(-1);
    expect(index.positions.slice(4)).toEqual([6, 7, 8]);
  });

  it('keeps an anchor when text still exists and migrates the document offsets', () => {
    const result = resolveCommentAnchor(anchor('第二段'), doc('新增', '第一段', '第二段'), 1);
    expect(result.anchor_status).toBe('attached');
    expect(result.anchor.start).toBe(10);
    expect(result.anchor.end).toBe(13);
    expect(result.anchor.version).toBe(1);
  });

  it('marks an anchor orphaned when its original text is gone', () => {
    const result = resolveCommentAnchor(anchor('第二段'), doc('第一段'), 2);
    expect(result.anchor_status).toBe('orphaned');
    expect(result.orphaned_reason).toBe('quote_missing');
    // 原文引用保留，供面板展示失联前内容
    expect(result.anchor.original_text).toBe('第二段');
  });

  it('uses before_text to disambiguate duplicated quotes', () => {
    const result = resolveCommentAnchor(
      anchor('重复', { before_text: '前言\n' }),
      doc('前言', '重复', '重复'),
      0
    );
    expect(result.anchor_status).toBe('attached');
    expect(result.anchor.start).toBe(5);
    expect(result.anchor.end).toBe(7);
  });

  it('keeps an empty-quote anchor attached only while its position is in range', () => {
    const inside = resolveCommentAnchor(
      anchor('', { start: 0, end: 1 }),
      doc('正文'),
      3
    );
    expect(inside.anchor_status).toBe('attached');
    expect(inside.anchor.version).toBe(3);

    const outside = resolveCommentAnchor(
      anchor('', { start: 99, end: 100 }),
      doc('正文'),
      3
    );
    expect(outside.anchor_status).toBe('orphaned');
    expect(outside.orphaned_reason).toBe('empty_quote');
  });
});
