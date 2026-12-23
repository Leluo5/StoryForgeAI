import { parseDocument } from '@storyforge/editor-schema';
import type { AnnotationRef } from '@storyforge/contracts';
import type { Node } from 'prosemirror-model';
import { EditorState, TextSelection, type Transaction } from 'prosemirror-state';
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

/**
 * 优化前的全量遍历实现，作为「增量结果与全量重建一致」的参照口径（T1.3）。
 * 不引用被测模块的缓存逻辑，任何结构共享/位移错误都会在这里暴露。
 */
function referenceIndex(doc: Node) {
  const paragraphs: { pid: string; from: number; to: number; text: string }[] = [];
  doc.descendants((node, pos) => {
    if (node.type.name !== 'paragraph' && node.type.name !== 'heading') return true;
    const pid = typeof node.attrs.pid === 'string' ? (node.attrs.pid as string) : null;
    if (!pid) return false;
    paragraphs.push({ pid, from: pos + 1, to: pos + 1 + node.content.size, text: node.textContent });
    return false;
  });
  return paragraphs;
}

function expectMatchesFullRebuild(doc: Node) {
  const index = buildParagraphIndex(doc);
  const reference = referenceIndex(doc);
  expect(index.paragraphs).toEqual(reference);
  expect([...index.byPid.keys()]).toEqual(reference.map((paragraph) => paragraph.pid));
  for (const paragraph of reference) {
    expect(index.byPid.get(paragraph.pid)).toEqual(paragraph);
  }
}

function applyEdit(doc: Node, edit: (tr: Transaction) => void) {
  const tr = EditorState.create({ doc }).tr;
  edit(tr);
  return tr.doc;
}

describe('段落索引缓存与失效（T1.3）', () => {
  it('reuses the same index for an unchanged document', () => {
    const doc = documentWith(['AAA', 'BBB', 'CCC']);
    const first = buildParagraphIndex(doc);
    // ProseMirror 文档不可变：同一实例重复构建不再遍历全文
    expect(buildParagraphIndex(doc)).toBe(first);
  });

  it('keeps paragraph ranges correct after an edit shifts later blocks', () => {
    const doc = documentWith(['AAA', 'BBB', 'CCC']);
    const before = buildParagraphIndex(doc);
    const edited = applyEdit(doc, (tr) => tr.insertText('ZZ', before.paragraphs[0]!.from));
    const index = buildParagraphIndex(edited);
    expect(index).not.toBe(before);
    expectMatchesFullRebuild(edited);
    expect(index.byPid.get(PIDS[0]!)?.text).toBe('ZZAAA');
    // 后两段位置整体后移 2，索引必须跟着位移（结构共享不能沿用旧绝对偏移）
    expect(index.byPid.get(PIDS[1]!)?.from).toBe(before.byPid.get(PIDS[1]!)!.from + 2);
    expect(index.byPid.get(PIDS[2]!)?.text).toBe('CCC');
    // 位移后批注仍按 pid 命中改后的段落
    const shifted = indexAnnotations(edited, [makeRef({ anchor: { type: 'paragraph', pid: PIDS[0]!, excerpt: 'AAA' } })], index);
    expect(shifted.get(PIDS[0]!)?.total).toBe(1);

    // 段内文本整体替换后，按摘录校验的 getter 应转为 stale（计数不刷新即视为缓存失效错误）
    const cleared = applyEdit(doc, (tr) => tr.insertText('QQQ', before.paragraphs[0]!.from, before.paragraphs[0]!.to));
    const clearedGroups = indexAnnotations(
      cleared,
      [makeRef({ anchor: { type: 'paragraph', pid: PIDS[0]!, excerpt: 'AAA' } })],
      buildParagraphIndex(cleared)
    );
    expect(clearedGroups.get(PIDS[0]!)?.total).toBe(0);
    expect(clearedGroups.get(PIDS[0]!)?.hasInactive).toBe(true);
  });

  it('drops deleted paragraphs and renumbers the rest', () => {
    const doc = documentWith(['AAA', 'BBB', 'CCC']);
    const before = buildParagraphIndex(doc);
    const second = before.paragraphs[1]!;
    const removed = applyEdit(doc, (tr) => tr.delete(second.from - 1, second.to + 1));
    const index = buildParagraphIndex(removed);
    expectMatchesFullRebuild(removed);
    expect(index.byPid.has(PIDS[1]!)).toBe(false);
    // 删除中段后，后一段顶上来占据同一文档位置
    expect(index.paragraphs[1]?.pid).toBe(PIDS[2]);
    expect(index.byPid.get(PIDS[2]!)?.from).toBe(second.from);
    expect(index.byPid.get(PIDS[2]!)?.text).toBe('CCC');
  });

  it('keeps the index valid when only the selection changes', () => {
    const doc = documentWith(['AAA', 'BBB']);
    const before = buildParagraphIndex(doc);
    const state = EditorState.create({ doc });
    const moved = state.apply(state.tr.setSelection(TextSelection.create(doc, before.paragraphs[1]!.from)));
    expect(moved.doc).toBe(doc);
    expect(buildParagraphIndex(moved.doc)).toBe(before);
    expectMatchesFullRebuild(moved.doc);
  });

  it('matches a full rebuild for nested blocks (lists)', () => {
    const doc = parseDocument({
      type: 'doc',
      content: [
        { type: 'paragraph', attrs: { pid: PIDS[0]! }, content: [{ type: 'text', text: 'AAA' }] },
        {
          type: 'bullet_list',
          content: [
            { type: 'list_item', content: [{ type: 'paragraph', attrs: { pid: PIDS[1]! }, content: [{ type: 'text', text: 'B1' }] }] },
            { type: 'list_item', content: [{ type: 'paragraph', attrs: { pid: PIDS[2]! }, content: [{ type: 'text', text: 'B2' }] }] }
          ]
        },
        { type: 'paragraph', attrs: { pid: PIDS[3]! }, content: [{ type: 'text', text: 'CCC' }] }
      ]
    });
    expectMatchesFullRebuild(doc);
    const index = buildParagraphIndex(doc);
    const edited = applyEdit(doc, (tr) => tr.insertText('!', index.byPid.get(PIDS[1]!)!.from));
    expectMatchesFullRebuild(edited);
  });
});

describe('indexAnnotations 视口裁剪（T1.1）', () => {
  it('only aggregates paragraphs intersecting the requested range', () => {
    const doc = documentWith(['AAA', 'BBB', 'CCC']);
    const index = buildParagraphIndex(doc);
    const refs = [
      makeRef({ anchor: { type: 'paragraph', pid: PIDS[0]!, excerpt: 'AAA' } }),
      makeRef({ anchor: { type: 'paragraph', pid: PIDS[1]!, excerpt: 'BBB' } }),
      makeRef({ anchor: { type: 'paragraph', pid: PIDS[2]!, excerpt: 'CCC' } })
    ];
    const all = indexAnnotations(doc, refs, index);
    const second = index.paragraphs[1]!;
    const scoped = indexAnnotations(doc, refs, index, { range: { from: second.from, to: second.to } });
    expect([...scoped.keys()]).toEqual([PIDS[1]]);
    // 裁剪只影响聚合范围，命中段的计数与全篇一致
    expect(scoped.get(PIDS[1]!)).toEqual(all.get(PIDS[1]!));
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
