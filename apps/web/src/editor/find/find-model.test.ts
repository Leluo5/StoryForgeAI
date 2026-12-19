import { describe, expect, it } from 'vitest';
import { parseDocument } from '@storyforge/editor-schema';
import {
  collectFindMatches,
  collectTextBlocks,
  DEFAULT_FIND_OPTIONS,
  FIND_MATCH_LIMIT,
  FindPatternError,
  isLatinQuery,
  nextIndexAfterReplace
} from './find-model';

const doc = parseDocument({
  type: 'doc',
  content: [
    { type: 'heading', attrs: { level: 2, pid: '11111111-1111-4111-8111-111111111111' }, content: [{ type: 'text', text: '雨夜 林墨' }] },
    {
      type: 'paragraph',
      attrs: { pid: '22222222-2222-4222-8222-222222222222' },
      content: [
        { type: 'text', text: '林' },
        { type: 'text', marks: [{ type: 'strong' }], text: '墨' },
        { type: 'text', text: '走进客栈。' }
      ]
    },
    {
      type: 'paragraph',
      attrs: { pid: '33333333-3333-4333-8333-333333333333' },
      content: [{ type: 'text', text: '苏晚说：Hello world hello' }]
    }
  ]
});

describe('collectFindMatches', () => {
  it('finds text across inline mark boundaries inside one paragraph', () => {
    const result = collectFindMatches(doc, '林墨');
    // 标题一次 + 正文跨 strong 一次
    expect(result.matches).toHaveLength(2);
    expect(result.matches[0]?.pid).toBe('11111111-1111-4111-8111-111111111111');
    expect(result.matches[1]?.pid).toBe('22222222-2222-4222-8222-222222222222');
    expect(doc.textBetween(result.matches[1]!.from, result.matches[1]!.to)).toBe('林墨');
  });

  it('does not match across paragraph boundaries', () => {
    const split = parseDocument({
      type: 'doc',
      content: [
        { type: 'paragraph', content: [{ type: 'text', text: '林' }] },
        { type: 'paragraph', content: [{ type: 'text', text: '墨' }] }
      ]
    });
    expect(collectFindMatches(split, '林墨').matches).toHaveLength(0);
  });

  it('respects case sensitivity and whole-word matching for latin text', () => {
    expect(collectFindMatches(doc, 'hello').total).toBe(2);
    expect(collectFindMatches(doc, 'hello', { ...DEFAULT_FIND_OPTIONS, caseSensitive: true }).total).toBe(1);
    expect(collectFindMatches(doc, 'Hello', { ...DEFAULT_FIND_OPTIONS, wholeWord: true }).total).toBe(2);
    expect(collectFindMatches(doc, 'Hell', { ...DEFAULT_FIND_OPTIONS, wholeWord: true }).total).toBe(0);
  });

  it('ignores whole-word mode for CJK queries', () => {
    expect(isLatinQuery('林墨')).toBe(false);
    expect(collectFindMatches(doc, '林墨', { ...DEFAULT_FIND_OPTIONS, wholeWord: true }).total).toBe(2);
  });

  it('supports regex and reports invalid patterns without throwing raw SyntaxError', () => {
    const result = collectFindMatches(doc, '林.', { ...DEFAULT_FIND_OPTIONS, regex: true });
    expect(result.total).toBe(2);
    expect(() => collectFindMatches(doc, '([', { ...DEFAULT_FIND_OPTIONS, regex: true })).toThrow(FindPatternError);
  });

  it('caps matches at the 1000 limit and marks the result truncated', () => {
    const long = parseDocument({
      type: 'doc',
      content: [{
        type: 'paragraph',
        content: [{ type: 'text', text: '墨'.repeat(FIND_MATCH_LIMIT + 5) }]
      }]
    });
    const result = collectFindMatches(long, '墨');
    expect(result.matches).toHaveLength(FIND_MATCH_LIMIT);
    expect(result.truncated).toBe(true);
    expect(result.total).toBe(FIND_MATCH_LIMIT + 1);
  });

  it('returns empty result for empty query', () => {
    expect(collectFindMatches(doc, '').matches).toHaveLength(0);
  });
});

describe('collectTextBlocks', () => {
  it('maps every character back to a document position', () => {
    const blocks = collectTextBlocks(doc);
    expect(blocks).toHaveLength(3);
    for (const block of blocks) {
      expect(block.positions).toHaveLength(block.text.length);
    }
  });
});

describe('nextIndexAfterReplace', () => {
  it('keeps the cursor on the next match after a replacement', () => {
    const matches = [
      { from: 1, to: 3, text: 'aa', pid: null },
      { from: 10, to: 12, text: 'aa', pid: null }
    ];
    expect(nextIndexAfterReplace(matches, 1, 3)).toBe(1);
    expect(nextIndexAfterReplace(matches, 10, 12)).toBe(0);
  });
});
