import { parseDocument } from '@storyforge/editor-schema';
import type { AnnotationRef } from '@storyforge/contracts';
import { describe, expect, it } from 'vitest';
import {
  buildParagraphIndex,
  countsSignature,
  findParagraphPosition,
  gutterLabel,
  indexAnnotations,
  MAX_ANNOTATION_PARAGRAPHS,
  paragraphAt,
  resolveCitationTarget
} from './annotation-index';

const CHAPTER = '11111111-1111-4111-8111-111111111111';
const NOW = '2026-12-17T10:00:00Z';

const PIDS = Array.from({ length: 7 }, (_, index) => `0000000${index}-0000-4000-8000-00000000000${index}`);

let counter = 0;
function nextId(): string {
  counter += 1;
  return `99999999-9999-4999-8999-${String(counter).padStart(12, '0')}`;
}

function makeRef(overrides: Partial<AnnotationRef> = {}): AnnotationRef {
  return {
    id: nextId(),
    kind: 'comment',
    chapter_id: CHAPTER,
    anchor: { type: 'paragraph', pid: PIDS[0]!, excerpt: 'AAA' },
    source: {
      type: 'comment_thread',
      id: nextId(),
      label: '评论',
      status: 'open',
      jump: { surface: 'comment', id: nextId() }
    },
    state: 'active',
    stale: false,
    priority: 'P0',
    form: 'inline',
    updated_at: NOW,
    ...overrides
  };
}

function documentWith(texts: readonly string[]) {
  return parseDocument({
    type: 'doc',
    content: texts.map((text, index) => ({
      type: 'paragraph',
      attrs: { pid: PIDS[index] },
      content: text ? [{ type: 'text', text }] : []
    }))
  });
}

describe('buildParagraphIndex / paragraphAt', () => {
  it('maps pids to document ranges and resolves document positions', () => {
    const doc = documentWith(['AAA', 'BBB']);
    const index = buildParagraphIndex(doc);
    expect(index.paragraphs).toHaveLength(2);
    expect(index.byPid.get(PIDS[0]!)?.text).toBe('AAA');
    expect(index.byPid.get(PIDS[1]!)?.from).toBe(index.paragraphs[1]!.from);
    expect(paragraphAt(index, index.paragraphs[1]!.from + 1)?.pid).toBe(PIDS[1]);
    // 段间隔（块边界）归到前一段
    expect(paragraphAt(index, index.paragraphs[0]!.to + 1)?.pid).toBe(PIDS[0]);
  });
});

describe('indexAnnotations', () => {
  it('aggregates paragraph anchors by pid', () => {
    const doc = documentWith(['AAA', 'BBB']);
    const groups = indexAnnotations(doc, [
      makeRef(),
      makeRef({ kind: 'knowledge_citation', anchor: { type: 'paragraph', pid: PIDS[0]!, excerpt: 'AAA' } })
    ]);
    const group = groups.get(PIDS[0]!);
    expect(group?.counts.comment).toBe(1);
    expect(group?.counts.knowledge_citation).toBe(1);
    expect(group?.total).toBe(2);
    expect(group?.hasInactive).toBe(false);
    expect(gutterLabel(group!)).toBe('本段有 2 条批注：评论 1、知识引用 1');
  });

  it('resolves doc-offset ranges (comments) back to the paragraph and validates the quote', () => {
    const doc = documentWith(['AAA', 'BBB']);
    const index = buildParagraphIndex(doc);
    const first = index.byPid.get(PIDS[0]!)!;
    const anchor = {
      type: 'range' as const,
      offsetBase: 'doc' as const,
      start_pid: null,
      end_pid: null,
      start: first.from + 1,
      end: first.from + 3,
      quote: 'AA',
      version: 1
    };
    const ok = indexAnnotations(doc, [makeRef({ anchor })], index).get(PIDS[0]!);
    expect(ok?.total).toBe(1);
    expect(ok?.refs[0]?.startOffset).toBe(1);

    const stale = indexAnnotations(doc, [makeRef({ anchor: { ...anchor, quote: 'ZZ' } })], index).get(PIDS[0]!);
    expect(stale?.total).toBe(0);
    expect(stale?.hasInactive).toBe(true);
    expect(stale?.refs[0]?.stale).toBe(true);
  });

  it('resolves paragraph-offset ranges and rejects a mismatching quote', () => {
    const doc = documentWith(['AAA', 'BBB']);
    const index = buildParagraphIndex(doc);
    const anchor = {
      type: 'range' as const,
      offsetBase: 'paragraph' as const,
      start_pid: PIDS[1]!,
      end_pid: PIDS[1]!,
      start: 0,
      end: 2,
      quote: 'BB',
      version: 2
    };
    expect(indexAnnotations(doc, [makeRef({ anchor })], index).get(PIDS[1]!)?.total).toBe(1);
    expect(
      indexAnnotations(doc, [makeRef({ anchor: { ...anchor, quote: 'CC' } })], index).get(PIDS[1]!)?.hasInactive
    ).toBe(true);
  });

  it('ignores chapter anchors and pids that are missing from the document', () => {
    const doc = documentWith(['AAA']);
    const groups = indexAnnotations(doc, [
      makeRef({ anchor: { type: 'chapter', excerpt: '整章' } }),
      makeRef({ anchor: { type: 'paragraph', pid: '00000000-0000-4000-8000-0000000000ff', excerpt: '' } })
    ]);
    expect(groups.size).toBe(0);
  });

  it('limits multi-paragraph coverage to the first and last paragraph beyond 5 blocks', () => {
    const doc = documentWith(['AAA', 'BBB', 'CCC', 'DDD', 'EEE', 'FFF', 'GGG']);
    const index = buildParagraphIndex(doc);
    const first = index.paragraphs[0]!;
    const last = index.paragraphs[index.paragraphs.length - 1]!;
    const anchor = {
      type: 'range' as const,
      offsetBase: 'doc' as const,
      start_pid: null,
      end_pid: null,
      start: first.from,
      end: last.to,
      version: 1
    };
    const groups = indexAnnotations(doc, [makeRef({ anchor })], index);
    expect(MAX_ANNOTATION_PARAGRAPHS).toBe(5);
    expect([...groups.keys()]).toEqual([PIDS[0], PIDS[6]]);
  });

  it('spreads multi-paragraph coverage across every block up to 5', () => {
    const doc = documentWith(['AAA', 'BBB', 'CCC', 'DDD']);
    const index = buildParagraphIndex(doc);
    const anchor = {
      type: 'range' as const,
      offsetBase: 'doc' as const,
      start_pid: null,
      end_pid: null,
      start: index.paragraphs[0]!.from,
      end: index.paragraphs[3]!.to,
      version: 1
    };
    const groups = indexAnnotations(doc, [makeRef({ anchor })], index);
    expect([...groups.keys()]).toEqual([PIDS[0], PIDS[1], PIDS[2], PIDS[3]]);
  });

  it('counts only active, non-stale annotations', () => {
    const doc = documentWith(['AAA']);
    const groups = indexAnnotations(doc, [
      makeRef(),
      makeRef({ state: 'detached' }),
      makeRef({ stale: true })
    ]);
    const group = groups.get(PIDS[0]!)!;
    expect(group.total).toBe(1);
    expect(group.refs).toHaveLength(3);
    expect(group.hasInactive).toBe(true);
  });

  it('changes the counts signature when counts change', () => {
    const doc = documentWith(['AAA']);
    const one = indexAnnotations(doc, [makeRef()]).get(PIDS[0]!)!;
    const two = indexAnnotations(doc, [makeRef(), makeRef()]).get(PIDS[0]!)!;
    expect(countsSignature(one)).not.toBe(countsSignature(two));
  });
});

describe('resolveCitationTarget / findParagraphPosition（T08 创建入口）', () => {
  it('cites the whole paragraph when the cursor is collapsed', () => {
    const doc = documentWith(['AAA', 'BBB']);
    const index = buildParagraphIndex(doc);
    const caret = index.paragraphs[0]!.from + 1;
    expect(resolveCitationTarget(doc, caret, caret, index)).toEqual({
      paragraphPid: PIDS[0],
      excerpt: 'AAA'
    });
  });

  it('clamps a cross-paragraph selection to the start paragraph (D08)', () => {
    const doc = documentWith(['AAA', 'BBB']);
    const index = buildParagraphIndex(doc);
    const target = resolveCitationTarget(doc, index.paragraphs[0]!.from + 1, index.paragraphs[1]!.to, index);
    expect(target).toEqual({
      paragraphPid: PIDS[0],
      excerpt: 'AA',
      rangeStart: 1,
      rangeEnd: 3
    });
  });

  it('finds the paragraph position for panel jumps', () => {
    const doc = documentWith(['AAA', 'BBB']);
    const index = buildParagraphIndex(doc);
    expect(findParagraphPosition(doc, PIDS[1]!)).toBe(index.paragraphs[1]!.from);
    expect(findParagraphPosition(doc, '00000000-0000-4000-8000-0000000000ff')).toBeUndefined();
  });
});
