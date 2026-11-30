import { parseDocument, schema } from '@storyforge/editor-schema';
import { EditorState, TextSelection } from 'prosemirror-state';
import { EditorView } from 'prosemirror-view';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  captureCoords,
  captureSnapshot,
  coordsFromEvent,
  createContextMenuPlugin,
  type ContextMenuRequest,
  type ContextMenuTrigger,
} from './context-menu';

// 构造一个可用的 ProseMirror 视图（jsdom 下 coordsAtPos 需 mock）。
function makeView(text: string, baseVersion = 1): EditorView {
  const doc = parseDocument({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text }] }] });
  const state = EditorState.create({ schema, doc });
  const host = document.createElement('div');
  document.body.appendChild(host);
  const view = new EditorView(host, { state });
  // jsdom 无布局：mock coordsAtPos 返回固定值（用 Object.defineProperty 覆盖只读方法）
  Object.defineProperty(view, 'coordsAtPos', {
    value: vi.fn(() => ({ top: 100, bottom: 110, left: 200, right: 300 })),
    configurable: true,
  });
  return view;
}

const views: EditorView[] = [];
function track(view: EditorView): EditorView {
  views.push(view);
  return view;
}

afterEach(() => {
  views.splice(0).forEach((view) => view.destroy());
  document.body.innerHTML = '';
});

describe('captureSnapshot', () => {
  it('captures from/to/text/baseVersion (§5.1 快照采集)', () => {
    const view = track(makeView('这是一段用于测试的文字'));
    view.dispatch(view.state.tr.setSelection(new TextSelection(
      view.state.doc.resolve(0),
      view.state.doc.resolve(4)
    )));
    const snapshot = captureSnapshot(view, 7);
    expect(snapshot).toEqual({ from: 0, to: 4, text: view.state.doc.textBetween(0, 4, '\n', '\n'), baseVersion: 7 });
  });

  it('captures empty text for a collapsed selection (无选区)', () => {
    const view = track(makeView('文字'));
    const snapshot = captureSnapshot(view, 2);
    expect(snapshot.from).toBe(snapshot.to);
    expect(snapshot.text).toBe('');
  });
});

describe('captureCoords', () => {
  it('uses the selection end when there is a non-empty selection (§3.2-1)', () => {
    const view = track(makeView('abcdef'));
    view.dispatch(view.state.tr.setSelection(new TextSelection(
      view.state.doc.resolve(1),
      view.state.doc.resolve(5)
    )));
    const coords = captureCoords(view);
    expect(coords).toEqual({ top: 100, bottom: 110, left: 200, right: 300 });
    expect(view.coordsAtPos).toHaveBeenCalledWith(5);
  });

  it('uses the cursor position when the selection is collapsed', () => {
    const view = track(makeView('abcdef'));
    view.dispatch(view.state.tr.setSelection(new TextSelection(
      view.state.doc.resolve(3)
    )));
    captureCoords(view);
    expect(view.coordsAtPos).toHaveBeenCalledWith(3);
  });
});

describe('coordsFromEvent', () => {
  it('maps pointer coordinates to an anchor rect (§3.2)', () => {
    expect(coordsFromEvent(42, 88)).toEqual({ top: 88, bottom: 88, left: 42, right: 42 });
  });
});

describe('createContextMenuPlugin', () => {
  function setup() {
    const onRequestMenu = vi.fn((_payload: ContextMenuRequest, _trigger: ContextMenuTrigger) => {});
    const getBaseVersion = vi.fn(() => 5);
    const plugin = createContextMenuPlugin({ getBaseVersion, onRequestMenu });
    const doc = parseDocument({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: '测试文字' }] }] });
    const state = EditorState.create({ schema, doc, plugins: [plugin] });
    const host = document.createElement('div');
    document.body.appendChild(host);
    const view = new EditorView(host, { state });
    Object.defineProperty(view, 'coordsAtPos', {
      value: vi.fn(() => ({ top: 50, bottom: 60, left: 30, right: 40 })),
      configurable: true,
    });
    views.push(view);
    return { onRequestMenu, getBaseVersion, view };
  }

  it('intercepts contextmenu, prevents default, and reports with pointer coords (§5.1)', () => {
    const { onRequestMenu, view } = setup();
    // 选中「测试」二字（0-2），验证右键采集当前选区快照
    view.dispatch(view.state.tr.setSelection(new TextSelection(view.state.doc.resolve(0), view.state.doc.resolve(2))));
    const event = new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 42, clientY: 88 });
    const prevented = view.dom.dispatchEvent(event);
    expect(prevented).toBe(false); // preventDefault 被调用后 dispatchEvent 返回 false
    expect(onRequestMenu).toHaveBeenCalledTimes(1);
    const [payload, trigger] = onRequestMenu.mock.calls[0]!;
    expect(trigger).toBe('contextmenu');
    expect(payload.coords).toEqual({ top: 88, bottom: 88, left: 42, right: 42 });
    expect(payload.snapshot.baseVersion).toBe(5);
    expect(payload.snapshot.text).toBe(view.state.doc.textBetween(0, 2, '\n', '\n'));
  });

  it('opens on Shift+F10 with keyboard trigger (§3.4 键盘路径)', () => {
    const { onRequestMenu, view } = setup();
    const event = new KeyboardEvent('keydown', { key: 'F10', shiftKey: true, bubbles: true, cancelable: true });
    const handled = view.dom.dispatchEvent(event);
    expect(handled).toBe(false);
    expect(onRequestMenu).toHaveBeenCalledTimes(1);
    const [payload, trigger] = onRequestMenu.mock.calls[0]!;
    expect(trigger).toBe('keyboard');
    expect(payload.coords).toEqual({ top: 50, bottom: 60, left: 30, right: 40 });
  });

  it('does not open on plain F10 or other keys', () => {
    const { onRequestMenu, view } = setup();
    view.dom.dispatchEvent(new KeyboardEvent('keydown', { key: 'F10', bubbles: true }));
    view.dom.dispatchEvent(new KeyboardEvent('keydown', { key: 'F5', shiftKey: true, bubbles: true }));
    expect(onRequestMenu).not.toHaveBeenCalled();
  });
});
