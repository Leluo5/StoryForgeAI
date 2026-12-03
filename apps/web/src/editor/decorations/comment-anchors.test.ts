import { parseDocument } from '@storyforge/editor-schema';
import type { Comment } from '@storyforge/contracts';
import { EditorState } from 'prosemirror-state';
import { describe, expect, it } from 'vitest';
import {
  COMMENT_ANCHOR_CLASS,
  COMMENT_ANCHOR_DATA_ATTR,
  CommentDecorationSource,
  buildCommentDecorations
} from './comment-anchors';

const CHAPTER_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const AUTHOR_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

function paragraph(text: string): Record<string, unknown> {
  return {
    type: 'paragraph',
    attrs: { pid: '11111111-1111-4111-8111-111111111111' },
    content: [{ type: 'text', text }]
  };
}

function threeParagraphDocument() {
  return {
    type: 'doc',
    content: [paragraph('AAAA'), paragraph('BBBB'), paragraph('CCCC')]
  };
}

interface Fixture {
  id: string;
  start: number;
  end: number;
  status?: Comment['status'];
  anchorStatus?: Comment['anchor_status'];
}

function commentFixture(overrides: Fixture): Comment {
  return {
    id: overrides.id,
    chapter_id: CHAPTER_ID,
    anchor: {
      start: overrides.start,
      end: overrides.end,
      original_text: '',
      before_text: '',
      after_text: '',
      version: 0
    },
    content: '评论内容',
    author_id: AUTHOR_ID,
    parent_id: null,
    status: overrides.status ?? 'open',
    anchor_status: overrides.anchorStatus ?? 'attached',
    created_at: '2026-01-01T00:00:00.000Z',
    updated_at: '2026-01-01T00:00:00.000Z'
  };
}

// Decoration.inline 的第 3 参是 attrs（应用到 DOM），运行时存储在 decoration.type.attrs；
// ProseMirror 未在公开类型中暴露该字段，此处集中做一次收窄断言，避免散落 any。
function decorationAttrs(decoration: import('prosemirror-view').Decoration): Record<string, string> {
  return (decoration as unknown as { type?: { attrs?: Record<string, string> } }).type?.attrs ?? {};
}

function anchorIds(found: readonly import('prosemirror-view').Decoration[]): string[] {
  return found
    .map((decoration) => decorationAttrs(decoration)[COMMENT_ANCHOR_DATA_ATTR])
    .filter((value): value is string => typeof value === 'string');
}

function commentById(id: string, start: number, end: number): Comment {
  return commentFixture({ id, start, end });
}

describe('comment anchor decorations', () => {
  it('renders attached and open comments as inline decorations', () => {
    const doc = parseDocument(threeParagraphDocument());
    const posB = doc.child(0).nodeSize;
    const comments = [commentById('c1', 1, posB), commentById('c2', posB + 1, posB + 3)];

    const found = buildCommentDecorations(doc, comments).find();

    expect(found).toHaveLength(2);
    expect(decorationAttrs(found[0]!).class).toBe(COMMENT_ANCHOR_CLASS);
    expect(decorationAttrs(found[0]!)[COMMENT_ANCHOR_DATA_ATTR]).toBe('c1');
    expect(decorationAttrs(found[1]!)[COMMENT_ANCHOR_DATA_ATTR]).toBe('c2');
  });

  it('ignores orphaned, resolved and reopened-excluded comments', () => {
    const doc = parseDocument(threeParagraphDocument());
    const comments = [
      commentFixture({ id: 'orphan', start: 1, end: 3, anchorStatus: 'orphaned' }),
      commentFixture({ id: 'resolved', start: 1, end: 3, status: 'resolved' }),
      commentById('open', 1, 3),
      commentById('reopened2', 4, 6)
    ];
    comments[3] = commentFixture({ id: 'reopened2', start: 4, end: 6, status: 'reopened' });

    const found = buildCommentDecorations(doc, comments).find();

    expect(anchorIds(found).sort()).toEqual(['open', 'reopened2']);
  });

  it('only decorates comments intersecting the viewport range', () => {
    const doc = parseDocument(threeParagraphDocument());
    const posB = doc.child(0).nodeSize;
    const posC = posB + doc.child(1).nodeSize;
    const comments = [
      commentById('c1', 1, 3),
      commentById('c2', posB + 1, posB + 3),
      commentById('c3', posC + 1, posC + 3)
    ];

    const found = buildCommentDecorations(doc, comments, {
      range: { from: posB, to: posC - 1 }
    }).find();

    expect(anchorIds(found)).toEqual(['c2']);
  });

  it('clamps out-of-bounds ends to the document size', () => {
    const doc = parseDocument(threeParagraphDocument());
    const comments = [commentById('edge', doc.content.size - 1, doc.content.size + 100)];

    const found = buildCommentDecorations(doc, comments).find();

    expect(found).toHaveLength(1);
    expect(found[0]?.from).toBe(doc.content.size - 1);
    expect(found[0]?.to).toBe(doc.content.size);
  });

  it('hides everything at the L3 tier', () => {
    const doc = parseDocument(threeParagraphDocument());
    const comments = [commentById('c1', 1, 3)];

    expect(buildCommentDecorations(doc, comments, { tier: 'L3' }).find()).toHaveLength(0);
  });

  it('forcedCommentId renders the target even at L3 or outside the viewport（T07）', () => {
    const doc = parseDocument(threeParagraphDocument());
    const posB = doc.child(0).nodeSize;
    const comments = [
      commentById('c1', 1, 3),
      commentById('c2', posB + 1, posB + 3)
    ];

    // L3 下只有 forced 目标渲染，其余全部隐藏。
    const l3 = buildCommentDecorations(doc, comments, {
      tier: 'L3',
      forcedCommentId: 'c2'
    }).find();
    expect(anchorIds(l3)).toEqual(['c2']);

    // 视口完全不包含任何常规评论（区间取文档末尾），forced 目标仍单独渲染。
    const offscreen = buildCommentDecorations(doc, comments, {
      range: { from: doc.content.size, to: doc.content.size + 10 },
      forcedCommentId: 'c2'
    }).find();
    expect(anchorIds(offscreen)).toEqual(['c2']);
  });

  it('is a pure function: decorations do not mutate the document', () => {
    const doc = parseDocument(threeParagraphDocument());
    const before = doc.toJSON();
    const comments = [commentById('c1', 1, 3)];

    buildCommentDecorations(doc, comments);

    expect(doc.toJSON()).toEqual(before);
  });

  it('caches by document, comments, range and tier', () => {
    const doc = parseDocument(threeParagraphDocument());
    const source = new CommentDecorationSource();
    const state = EditorState.create({ doc });
    const comments = [commentById('c1', 1, 3), commentById('c2', 5, 7)];

    expect(source.setComments(comments)).toBe(true);
    expect(source.setComments(comments)).toBe(false);

    const first = source.decorations(state);
    expect(source.decorations(state)).toBe(first);

    const byRange = source.decorations(state, { range: { from: 4, to: 8 } });
    expect(byRange).not.toBe(first);

    const byTier = source.decorations(state, { tier: 'L3' });
    expect(byTier).not.toBe(first);
    expect(byTier.find()).toHaveLength(0);

    source.setComments([commentById('c1', 1, 3)]);
    expect(source.decorations(state, { range: { from: 0, to: 100 } })).not.toBe(first);
  });
});
