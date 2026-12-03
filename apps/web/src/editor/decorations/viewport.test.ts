import { EditorState } from 'prosemirror-state';
import type { EditorView } from 'prosemirror-view';
import { parseDocument, schema } from '@storyforge/editor-schema';
import { describe, expect, it, vi } from 'vitest';
import {
  createViewportPlugin,
  createViewportScheduler,
  getViewport,
  resolveScroller,
  resolveViewportRange,
  viewportPluginKey
} from './viewport';

interface Rect {
  top: number;
  bottom: number;
  left: number;
  right: number;
}

const PID = '33333333-3333-4333-8333-333333333333';

function documentFixture() {
  return {
    type: 'doc',
    content: [
      {
        type: 'paragraph',
        attrs: { pid: PID },
        content: [{ type: 'text', text: 'hello' }]
      }
    ]
  };
}

const EDITOR_RECT: Rect = { top: 100, bottom: 900, left: 10, right: 810 };
const SCROLLER_RECT: Rect = { top: 0, bottom: 800, left: 0, right: 800 };

function fakeView(options: {
  size?: number;
  editorRect?: Rect;
  hits?: Array<{ pos: number } | null>;
}): { view: EditorView; calls: Array<{ left: number; top: number }> } {
  const hits = [...(options.hits ?? [])];
  const calls: Array<{ left: number; top: number }> = [];
  const view = {
    dom: { getBoundingClientRect: () => options.editorRect ?? EDITOR_RECT },
    state: { doc: { content: { size: options.size ?? 1000 } } },
    posAtCoords: (coords: { left: number; top: number }) => {
      calls.push(coords);
      return hits.shift() ?? null;
    }
  } as unknown as EditorView;
  return { view, calls };
}

function fakeScroller(rect: Rect): HTMLElement {
  return { getBoundingClientRect: () => rect } as unknown as HTMLElement;
}

describe('resolveViewportRange', () => {
  it('按编辑器与滚动区交集上下扩 buffer 后换算区间', () => {
    const { view, calls } = fakeView({ hits: [{ pos: 10 }, { pos: 900 }] });
    expect(resolveViewportRange(view, 50, fakeScroller(SCROLLER_RECT))).toEqual({
      from: 10,
      to: 900,
      full: false
    });
    expect(calls).toEqual([
      { left: 11, top: 50 },
      { left: 11, top: 850 }
    ]);
  });

  it('没有滚动容器时回退全文档', () => {
    const { view } = fakeView({});
    expect(resolveViewportRange(view, 800, null)).toEqual({ from: 0, to: 1000, full: true });
  });

  it('两端都取不到坐标时回退全文档', () => {
    const { view } = fakeView({ hits: [null, null] });
    expect(resolveViewportRange(view, 0, fakeScroller(SCROLLER_RECT))).toEqual({
      from: 0,
      to: 1000,
      full: true
    });
  });

  it('坐标越界时按文档长度截断', () => {
    const { view } = fakeView({ hits: [{ pos: -5 }, { pos: 5000 }] });
    expect(resolveViewportRange(view, 0, fakeScroller(SCROLLER_RECT))).toEqual({
      from: 0,
      to: 1000,
      full: false
    });
  });

  it('交集为空时回退全文档', () => {
    const { view } = fakeView({
      editorRect: { top: 900, bottom: 1000, left: 0, right: 100 },
      hits: [{ pos: 1 }, { pos: 2 }]
    });
    expect(resolveViewportRange(view, 0, fakeScroller({ top: 0, bottom: 100, left: 0, right: 800 }))).toEqual({
      from: 0,
      to: 1000,
      full: true
    });
  });
});

describe('resolveScroller', () => {
  it('向上查找工作台正文滚动区', () => {
    const scroller = document.createElement('main');
    scroller.className = 'workbench-center';
    const editor = document.createElement('div');
    scroller.appendChild(editor);

    expect(resolveScroller(editor)).toBe(scroller);
    expect(resolveScroller(document.createElement('div'))).toBeNull();
  });
});

describe('createViewportScheduler', () => {
  it('同一帧内多次 schedule 只执行一次，cancel 取消挂起任务', () => {
    const pending: Array<() => void> = [];
    let cancelled = 0;
    const run = vi.fn();
    const scheduler = createViewportScheduler(run, {
      request: (callback) => {
        pending.push(callback);
        return pending.length;
      },
      cancel: () => {
        cancelled += 1;
      }
    });

    scheduler.schedule();
    scheduler.schedule();
    expect(pending).toHaveLength(1);

    pending.shift()?.();
    expect(run).toHaveBeenCalledTimes(1);

    scheduler.schedule();
    expect(pending).toHaveLength(1);
    scheduler.cancel();
    expect(cancelled).toBe(1);
  });
});

describe('viewport plugin state', () => {
  it('未安装插件时按全文档返回', () => {
    const state = EditorState.create({ schema, doc: parseDocument(documentFixture()) });
    expect(getViewport(state)).toEqual({
      from: 0,
      to: state.doc.content.size,
      full: true,
      version: 0
    });
  });

  it('写入 meta 后返回视口区间，文档变化只递增版本', () => {
    const plugin = createViewportPlugin();
    let state = EditorState.create({ schema, doc: parseDocument(documentFixture()), plugins: [plugin] });

    state = state.apply(
      state.tr.setMeta(viewportPluginKey, { from: 2, to: 5, full: false, version: 1 })
    );
    expect(getViewport(state)).toEqual({ from: 2, to: 5, full: false, version: 1 });

    state = state.apply(state.tr.insertText('x', 1));
    expect(getViewport(state)).toEqual({ from: 2, to: 5, full: false, version: 2 });
  });
});
