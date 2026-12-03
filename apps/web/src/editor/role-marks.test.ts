import { parseDocument } from '@storyforge/editor-schema';
import { EditorState } from 'prosemirror-state';
import type { Decoration } from 'prosemirror-view';
import { describe, expect, it } from 'vitest';
import { RoleDecorationSource, buildRoleDecorations, marksSignature } from './role-marks';

const PID_A = '11111111-1111-4111-8111-111111111111';
const PID_B = '22222222-2222-4222-8222-222222222222';
const PID_C = '33333333-3333-4333-8333-333333333333';

function blockDocument() {
  return {
    type: 'doc',
    content: [
      { type: 'paragraph', attrs: { pid: PID_A }, content: [{ type: 'text', text: '林墨登场' }] },
      { type: 'heading', attrs: { level: 2, pid: PID_B }, content: [{ type: 'text', text: '旁白' }] }
    ]
  };
}

function threeBlockDocument() {
  return {
    type: 'doc',
    content: [
      { type: 'paragraph', attrs: { pid: PID_A }, content: [{ type: 'text', text: 'A' }] },
      { type: 'paragraph', attrs: { pid: PID_B }, content: [{ type: 'text', text: 'B' }] },
      { type: 'paragraph', attrs: { pid: PID_C }, content: [{ type: 'text', text: 'C' }] }
    ]
  };
}

function widgetCount(found: readonly Decoration[]): number {
  return found.filter((decoration) => String(decoration.spec?.key ?? '').startsWith('role-mark:')).length;
}

describe('role marks decorations', () => {
  it('resolves paragraph pids into one node decoration and one widget decoration', () => {
    const doc = parseDocument(blockDocument());
    const before = doc.toJSON();

    const set = buildRoleDecorations(doc, [{ pid: PID_A, label: '林墨（已归档）' }]);
    const found = set.find();

    expect(found).toHaveLength(2);
    // 节点装饰覆盖整段；widget 装饰落在段落起始（第一段从 0 开始，故 widget 在 1）
    const nodeDecoration = found.find((decoration) => decoration.from === 0);
    expect(nodeDecoration).toBeDefined();
    expect(nodeDecoration?.to).toBe(doc.child(0).nodeSize);

    const widget = found.find((decoration) => String(decoration.spec?.key ?? '').startsWith('role-mark:'));
    expect(widget).toBeDefined();
    expect(widget?.from).toBe(1);
    expect(String(widget?.spec.key)).toContain('林墨（已归档）');
    // 纯函数不得改动文档：装饰不进入 state.doc
    expect(doc.toJSON()).toEqual(before);
  });

  it('ignores pids that are not present in the document', () => {
    const doc = parseDocument(blockDocument());
    expect(buildRoleDecorations(doc, [{ pid: PID_B + '0', label: '不存在' }]).find()).toHaveLength(0);
    expect(buildRoleDecorations(doc, []).find()).toHaveLength(0);
    expect(buildRoleDecorations(doc, undefined).find()).toHaveLength(0);
  });

  it('rebuilds decorations when marks or the document change and caches otherwise', () => {
    const doc = parseDocument(blockDocument());
    const source = new RoleDecorationSource();

    expect(source.setMarks(undefined)).toBe(false);
    expect(source.setMarks([{ pid: PID_A, label: '林墨（已归档）' }])).toBe(true);
    expect(source.setMarks([{ pid: PID_A, label: '林墨（已归档）' }])).toBe(false);

    const state = EditorState.create({ doc });
    const first = source.decorations(state);
    expect(source.decorations(state)).toBe(first);
    expect(first.find()).toHaveLength(2);

    source.setMarks([{ pid: PID_A, label: '林墨（已恢复）' }]);
    const second = source.decorations(state);
    expect(second).not.toBe(first);
    expect(second.find().some((decoration) => String(decoration.spec?.key ?? '').includes('林墨（已恢复）'))).toBe(true);

    const nextState = EditorState.create({ doc: parseDocument(blockDocument()) });
    expect(source.decorations(nextState)).not.toBe(second);
  });

  it('builds a stable signature regardless of array identity', () => {
    expect(marksSignature([{ pid: PID_A, label: 'A' }])).toBe(marksSignature([{ pid: PID_A, label: 'A' }]));
    expect(marksSignature([{ pid: PID_A, label: 'A' }])).not.toBe(marksSignature([{ pid: PID_A, label: 'B' }]));
  });

  it('only decorates blocks intersecting the viewport range', () => {
    const doc = parseDocument(threeBlockDocument());
    const posB = doc.child(0).nodeSize;
    const posC = posB + doc.child(1).nodeSize;
    const marks = [
      { pid: PID_A, label: 'A' },
      { pid: PID_B, label: 'B' },
      { pid: PID_C, label: 'C' }
    ];

    const found = buildRoleDecorations(doc, marks, {
      range: { from: posB, to: posC - 1 },
      maxWidgets: 10
    }).find();

    expect(found).toHaveLength(2);
    expect(widgetCount(found)).toBe(1);
    expect(found.every((decoration) => decoration.from >= posB && decoration.from <= posC)).toBe(true);
  });

  it('treats the block start as inside the range and the next block as outside', () => {
    const doc = parseDocument(threeBlockDocument());
    const posB = doc.child(0).nodeSize;
    const marks = [
      { pid: PID_A, label: 'A' },
      { pid: PID_B, label: 'B' }
    ];

    const found = buildRoleDecorations(doc, marks, {
      range: { from: 0, to: posB },
      maxWidgets: 10
    }).find();

    expect(widgetCount(found)).toBe(1);
    expect(found.some((decoration) => decoration.from === posB)).toBe(false);
  });

  it('degrades entries beyond the widget budget to inline shading', () => {
    const doc = parseDocument(threeBlockDocument());
    const marks = [
      { pid: PID_A, label: 'A' },
      { pid: PID_B, label: 'B' },
      { pid: PID_C, label: 'C' }
    ];

    const found = buildRoleDecorations(doc, marks, { maxWidgets: 2 }).find();
    const inline = found.filter(
      (decoration) => decoration.from !== decoration.to && decoration.spec?.inlineFallback === true
    );

    expect(widgetCount(found)).toBe(2);
    expect(found.filter((decoration) => decoration.from !== decoration.to)).toHaveLength(3);
    expect(inline).toHaveLength(1);
  });

  it('always renders the forced pid outside the viewport and budget', () => {
    const doc = parseDocument(threeBlockDocument());
    const posB = doc.child(0).nodeSize;
    const sizeB = doc.child(1).nodeSize;
    const marks = [
      { pid: PID_A, label: 'A' },
      { pid: PID_B, label: 'B' }
    ];

    const found = buildRoleDecorations(doc, marks, {
      range: { from: 0, to: posB },
      maxWidgets: 0,
      forcedPid: PID_B
    }).find();

    expect(found.some((decoration) => decoration.from === posB && decoration.to === posB + sizeB)).toBe(true);
    expect(
      found.filter((decoration) => String(decoration.spec?.key ?? '') === `role-mark:${PID_B}:B`)
    ).toHaveLength(1);
    expect(found.find((decoration) => decoration.from === 0)?.spec?.inlineFallback).toBe(true);
  });

  it('invalidates the cache when range, budget or forced pid changes', () => {
    const doc = parseDocument(threeBlockDocument());
    const posB = doc.child(0).nodeSize;
    const source = new RoleDecorationSource();
    const state = EditorState.create({ doc });

    source.setMarks([
      { pid: PID_A, label: 'A' },
      { pid: PID_B, label: 'B' },
      { pid: PID_C, label: 'C' }
    ]);

    const first = source.decorations(state, { range: { from: 0, to: posB }, maxWidgets: 1 });
    expect(source.decorations(state, { range: { from: 0, to: posB }, maxWidgets: 1 })).toBe(first);

    const byRange = source.decorations(state, { range: { from: posB, to: posB + 1 }, maxWidgets: 1 });
    expect(byRange).not.toBe(first);

    const byBudget = source.decorations(state, { range: { from: 0, to: posB }, maxWidgets: 2 });
    expect(byBudget).not.toBe(first);

    const byForced = source.decorations(state, {
      range: { from: 0, to: posB },
      maxWidgets: 1,
      forcedPid: PID_C
    });
    expect(byForced).not.toBe(first);

    source.setMarks([{ pid: PID_A, label: 'A' }]);
    expect(source.decorations(state, { range: { from: 0, to: posB }, maxWidgets: 1 })).not.toBe(first);
  });
});
