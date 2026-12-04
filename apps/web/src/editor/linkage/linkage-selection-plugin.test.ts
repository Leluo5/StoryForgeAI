// M-Ed-4 T04：联动选区插件单测（含 BUG 防复发用例）。
// 覆盖：选区非空上报 context、塌陷/失焦上报 clear、同一选区去重。
// 关键回归：编辑器实例重建（空文档 → 真实文档）后，联动仍必须上报。
// 该场景下 Plugin 对象在两次创建间共享，若把 disposed/signature 放在插件工厂作用域，
// 旧实例 destroy 会把共享状态置真，新实例便永远不上报（联动静默失效）。

import { parseDocument, schema } from '@storyforge/editor-schema';
import { EditorState, TextSelection } from 'prosemirror-state';
import { EditorView } from 'prosemirror-view';
import { afterEach, describe, expect, it } from 'vitest';
import { createLinkageSelectionPlugin } from './linkage-selection-plugin';
import type { SelectionContext } from './types';

const views: EditorView[] = [];
afterEach(() => {
  views.splice(0).forEach((view) => view.destroy());
  document.body.innerHTML = '';
});

/** 挂载一个注册了联动插件的编辑器（plugins 需传入 state 才生效） */
function makeView(paragraphs: string[], plugin?: ReturnType<typeof createLinkageSelectionPlugin>): EditorView {
  const doc = paragraphs.length > 0
    ? parseDocument({
        type: 'doc',
        content: paragraphs.map((text) => ({ type: 'paragraph', content: [{ type: 'text', text }] }))
      })
    : parseDocument({ type: 'doc', content: [{ type: 'paragraph' }] });
  const state = EditorState.create({ schema, doc, plugins: plugin ? [plugin] : [] });
  const host = document.createElement('div');
  document.body.appendChild(host);
  const view = new EditorView(host, { state });
  views.push(view);
  return view;
}

function select(view: EditorView, from: number, to: number): void {
  view.dispatch(view.state.tr.setSelection(new TextSelection(view.state.doc.resolve(from), view.state.doc.resolve(to))));
}

describe('createLinkageSelectionPlugin', () => {
  it('选区非空上报 context，塌陷与失焦上报 clear', () => {
    const events: Array<SelectionContext | null> = [];
    const plugin = createLinkageSelectionPlugin({
      chapterId: 'ch-1',
      enabled: true,
      onContext: (context) => events.push(context)
    });
    const view = makeView(['林晚推开门，夜风裹着雨意涌进来。'], plugin);

    select(view, 1, 3);
    expect(events).toHaveLength(1);
    expect(events[0]?.type).toBe('name');
    expect(events[0]?.text).toBe('林晚');

    // 重复上报同一选区不产生新事件（签名去重）
    select(view, 1, 3);
    expect(events).toHaveLength(1);

    select(view, 1, 4);
    expect(events).toHaveLength(2);
    expect(events[1]?.text).toBe('林晚推');

    select(view, 3, 3); // 塌陷 → clear
    expect(events[events.length - 1]).toBeNull();

    select(view, 1, 3);
    view.dom.dispatchEvent(new FocusEvent('blur', { bubbles: true }));
    expect(events[events.length - 1]).toBeNull();
  });

  it('编辑器实例重建后联动仍上报（防复发：disposed 不能跨实例共享）', () => {
    const events: Array<SelectionContext | null> = [];
    // 两次创建共用同一个 Plugin 对象，模拟编辑器实例重建
    const plugin = createLinkageSelectionPlugin({
      chapterId: 'ch-1',
      enabled: true,
      onContext: (context) => events.push(context)
    });

    // 先挂载一个空文档编辑器（编辑器首帧以空文档创建，文档到位后重建实例）
    const first = makeView([], plugin);
    first.destroy();
    expect(events).toEqual([]);

    // 重建：真实文档编辑器，联动必须能上报
    const second = makeView(['林晚推开门，夜风裹着雨意涌进来。'], plugin);
    select(second, 1, 3);
    expect(events).toHaveLength(1);
    expect(events[0]?.text).toBe('林晚');
  });

  it('enabled=false 时不上报（D12：开关关闭行为与引入前一致）', () => {
    const events: Array<SelectionContext | null> = [];
    const plugin = createLinkageSelectionPlugin({
      chapterId: 'ch-1',
      enabled: false,
      onContext: (context) => events.push(context)
    });
    const view = makeView(['林晚推开门，夜风裹着雨意涌进来。'], plugin);
    select(view, 1, 3);
    expect(events).toEqual([]);
  });
});
