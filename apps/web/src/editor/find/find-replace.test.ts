import { afterEach, describe, expect, it } from 'vitest';
import { history, undo } from 'prosemirror-history';
import { EditorState } from 'prosemirror-state';
import { EditorView } from 'prosemirror-view';
import { parseDocument } from '@storyforge/editor-schema';
import { DEFAULT_FIND_OPTIONS } from './find-model';
import { replaceAll, replaceCurrent } from './find-replace';
import { dismissUndoBar } from '../undo/undo-bar';

const makeDoc = () => parseDocument({
  type: 'doc',
  content: [
    {
      type: 'paragraph',
      attrs: { pid: '11111111-1111-4111-8111-111111111111' },
      content: [
        { type: 'text', marks: [{ type: 'strong' }], text: '林墨' },
        { type: 'text', text: '走进客栈，林墨抬头。' }
      ]
    },
    {
      type: 'paragraph',
      attrs: { pid: '22222222-2222-4222-8222-222222222222' },
      content: [{ type: 'text', text: '林墨又遇见林墨。' }]
    }
  ]
});

let view: EditorView | undefined;
afterEach(() => {
  if (view) {
    view.dom.remove();
    view.destroy();
  }
  view = undefined;
  dismissUndoBar();
});

function mount(document = makeDoc()): EditorView {
  const host = window.document.createElement('div');
  window.document.body.appendChild(host);
  view = new EditorView(host, {
    state: EditorState.create({ doc: document, plugins: [history()] })
  });
  return view;
}

describe('replaceCurrent', () => {
  it('replaces one match and keeps the marks at the match start', () => {
    const editor = mount();
    const outcome = replaceCurrent(editor, {
      query: '林墨',
      options: DEFAULT_FIND_OPTIONS,
      replacement: '苏晚'
    }, 0);
    expect(outcome.ok).toBe(true);
    expect(outcome.replaced).toBe(1);
    expect(editor.state.doc.textContent).toContain('苏晚走进客栈');
    expect(editor.state.doc.textContent).toContain('林墨抬头');
    // 第一段首处命中来自 strong 文本，替换文本继承 strong
    const first = editor.state.doc.firstChild!;
    expect(first.firstChild?.marks.map((mark) => mark.type.name)).toContain('strong');
  });

  it('reports a failure when there is no match', () => {
    const editor = mount();
    const outcome = replaceCurrent(editor, {
      query: '不存在',
      options: DEFAULT_FIND_OPTIONS,
      replacement: 'x'
    }, 0);
    expect(outcome.ok).toBe(false);
    expect(outcome.replaced).toBe(0);
  });
});

describe('replaceAll', () => {
  it('replaces every match in one transaction that can be undone once', () => {
    const editor = mount();
    const original = editor.state.doc.textContent;
    const outcome = replaceAll(editor, {
      query: '林墨',
      options: DEFAULT_FIND_OPTIONS,
      replacement: '苏晚'
    });
    expect(outcome.ok).toBe(true);
    expect(outcome.replaced).toBe(4);
    expect(editor.state.doc.textContent).not.toContain('林墨');
    // 一次撤销回到替换前全文
    undo(editor.state, editor.dispatch);
    expect(editor.state.doc.textContent).toBe(original);
  });

  it('refuses to replace all when the match limit was exceeded', () => {
    const editor = mount(parseDocument({
      type: 'doc',
      content: [{
        type: 'paragraph',
        content: [{ type: 'text', text: '林墨'.repeat(1001) }]
      }]
    }));
    const outcome = replaceAll(editor, {
      query: '林墨',
      options: DEFAULT_FIND_OPTIONS,
      replacement: '苏晚'
    });
    expect(outcome.ok).toBe(false);
    expect(outcome.replaced).toBe(0);
  });
});
