import { describe, expect, it } from 'vitest';
import { EditorState } from 'prosemirror-state';
import { schema } from '@storyforge/editor-schema';
import { moveTopLevelBlock, textBlockAt, topLevelBlockStart } from './paragraph-handle';

const doc = schema.nodeFromJSON({
  type: 'doc',
  content: [
    { type: 'paragraph', content: [{ type: 'text', text: '第一段' }] },
    { type: 'paragraph', content: [{ type: 'text', text: '第二段' }] },
    { type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: '小节' }] }
  ]
});

function titles(state: EditorState): string[] {
  const values: string[] = [];
  state.doc.forEach((node) => values.push(node.textContent));
  return values;
}

describe('W22 段落把手', () => {
  it('识别光标所在的顶层文本块并给出整段选区边界', () => {
    const block = textBlockAt(doc, 1);
    expect(block).toMatchObject({ index: 0, from: 1, to: 4, text: '第一段' });
    expect(block!.blockStart).toBe(0);
    expect(block!.blockEnd).toBe(doc.child(0).nodeSize);
  });

  it('标题也可作为段落块；非文本块（列表）返回 null', () => {
    expect(textBlockAt(doc, topLevelBlockStart(doc, 2) + 1)?.text).toBe('小节');
    const list = schema.nodeFromJSON({
      type: 'doc',
      content: [{
        type: 'bullet_list',
        content: [{ type: 'list_item', content: [{ type: 'paragraph', content: [{ type: 'text', text: '列表项' }] }] }]
      }]
    });
    expect(textBlockAt(list, 2)).toBeNull();
  });

  it('拖到目标块之前/之后都按顶层顺序重排（源块在前时坐标不漂移）', () => {
    const before = EditorState.create({ doc });
    const beforeTr = before.tr;
    expect(moveTopLevelBlock(beforeTr, 0, 2, false)).toBe(true);
    expect(titles(before.apply(beforeTr))).toEqual(['第二段', '第一段', '小节']);

    const after = EditorState.create({ doc });
    const afterTr = after.tr;
    expect(moveTopLevelBlock(afterTr, 0, 2, true)).toBe(true);
    expect(titles(after.apply(afterTr))).toEqual(['第二段', '小节', '第一段']);
  });

  it('同一索引或越界时不产生事务', () => {
    const state = EditorState.create({ doc });
    expect(moveTopLevelBlock(state.tr, 0, 0, false)).toBe(false);
    expect(moveTopLevelBlock(state.tr, 0, 9, false)).toBe(false);
  });
});
