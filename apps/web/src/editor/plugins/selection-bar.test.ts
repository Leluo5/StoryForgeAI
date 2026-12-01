import { beforeAll, describe, expect, it, vi } from 'vitest';
import { EditorState, TextSelection } from 'prosemirror-state';
import { EditorView } from 'prosemirror-view';
import { parseDocument, schema } from '@storyforge/editor-schema';
import { createSelectionBarPlugin, type SelectionBarInfo } from './selection-bar';

// ───────────────────────────── 划词浮条插件（T27） ─────────────────────────────
// 只验证「选区 → 坐标上报」与收起时机；渲染与命令执行在 selection-bar.test.tsx。

beforeAll(() => {
  Range.prototype.getClientRects = (): DOMRectList => ({
    length: 0,
    item: () => null,
    [Symbol.iterator]: [][Symbol.iterator]
  }) as unknown as DOMRectList;
  Range.prototype.getBoundingClientRect = () => new DOMRect(12, 34, 0, 18);
});

function createEditor(onChange: (info: SelectionBarInfo | null) => void): EditorView {
  const host = document.createElement('div');
  document.body.appendChild(host);
  const doc = parseDocument({
    type: 'doc',
    content: [{ type: 'paragraph', content: [{ type: 'text', text: '一段足够长的选区文字' }] }]
  });
  return new EditorView(host, {
    state: EditorState.create({ schema, doc, plugins: [createSelectionBarPlugin({ onSelectionChange: onChange })] })
  });
}

describe('createSelectionBarPlugin', () => {
  it('非空选区上报范围与坐标', () => {
    const onChange = vi.fn();
    const view = createEditor(onChange);
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 1, 7)));

    expect(onChange).toHaveBeenCalled();
    const info = onChange.mock.calls.at(-1)?.[0] as SelectionBarInfo;
    expect(info).toMatchObject({ from: 1, to: 7 });
    expect(info.coords).toEqual(expect.objectContaining({ top: expect.any(Number), left: expect.any(Number) }));
    view.destroy();
  });

  it('选区塌陷时上报 null 收起浮条', () => {
    const onChange = vi.fn();
    const view = createEditor(onChange);
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 1, 7)));
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 3)));

    expect(onChange).toHaveBeenLastCalledWith(null);
    view.destroy();
  });

  it('编辑器失焦与销毁都会收起', () => {
    const onChange = vi.fn();
    const view = createEditor(onChange);
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 1, 7)));
    view.dom.dispatchEvent(new Event('blur'));
    expect(onChange).toHaveBeenLastCalledWith(null);

    onChange.mockClear();
    view.destroy();
    expect(onChange).toHaveBeenCalledWith(null);
  });
});
