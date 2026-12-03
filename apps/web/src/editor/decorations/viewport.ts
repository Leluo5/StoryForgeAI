// M-Ed-3 T02：视口追踪插件。
// 把滚动位置换算为文档区间，供装饰源只生成视口 ± buffer 内的内容。
// 只写插件 state（meta），不改文档、不进 undo 历史。

import { Plugin, PluginKey, type EditorState } from 'prosemirror-state';
import type { EditorView } from 'prosemirror-view';
import { DECORATION_CONFIG } from './config';

export interface ViewportBounds {
  from: number;
  to: number;
  /** 无法测量时为 true，调用方按全文档处理 */
  full: boolean;
}

export interface ViewportRange extends ViewportBounds {
  /** 每次区间变化/文档变化递增，供装饰源判断缓存是否失效 */
  version: number;
}

export const viewportPluginKey = new PluginKey<ViewportRange>('editor-decorations-viewport');

const DEFAULT_SCROLLER_SELECTOR = '.workbench-center';

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

/** 优先用工作台正文滚动区；没有时退化为全文档 */
export function resolveScroller(dom: HTMLElement, selector = DEFAULT_SCROLLER_SELECTOR): HTMLElement | null {
  return dom.closest(selector) as HTMLElement | null;
}

/**
 * 计算视口对应的文档区间：
 * - 取编辑器与滚动容器的交集，上下各扩 bufferPx；
 * - 用 posAtCoords 换算两端；两端都取不到时回退全文档；
 * - 结果按文档长度截断，保证 from ≤ to。
 */
export function resolveViewportRange(
  view: EditorView,
  bufferPx: number,
  scroller: HTMLElement | null
): ViewportBounds {
  const size = view.state.doc.content.size;
  if (!scroller) return { from: 0, to: size, full: true };

  const editorRect = view.dom.getBoundingClientRect();
  const scrollRect = scroller.getBoundingClientRect();
  const top = Math.max(editorRect.top, scrollRect.top) - bufferPx;
  const bottom = Math.min(editorRect.bottom, scrollRect.bottom) + bufferPx;
  if (bottom <= top) return { from: 0, to: size, full: true };

  const left = Math.max(editorRect.left, scrollRect.left) + 1;
  // posAtCoords 依赖 root.elementFromPoint（jsdom 未实现）与布局测量；测量失败时按全文档处理。
  let topHit: ReturnType<EditorView['posAtCoords']> = null;
  let bottomHit: ReturnType<EditorView['posAtCoords']> = null;
  try {
    topHit = view.posAtCoords({ left, top });
    bottomHit = view.posAtCoords({ left, top: bottom });
  } catch {
    return { from: 0, to: size, full: true };
  }
  if (!topHit && !bottomHit) return { from: 0, to: size, full: true };

  const from = clamp(topHit ? topHit.pos : 0, 0, size);
  const to = clamp(bottomHit ? bottomHit.pos : size, from, size);
  return { from, to, full: false };
}

/** 当前视口区间；未安装插件时按全文档处理 */
export function getViewport(state: EditorState): ViewportRange {
  return (
    viewportPluginKey.getState(state) ?? {
      from: 0,
      to: state.doc.content.size,
      full: true,
      version: 0
    }
  );
}

export interface ViewportScheduler {
  /** 同一帧内多次调用只执行一次 */
  schedule(): void;
  cancel(): void;
}

interface SchedulerOptions {
  request?: (callback: () => void) => number;
  cancel?: (handle: number) => void;
}

function requestFrame(callback: () => void): number {
  if (typeof requestAnimationFrame === 'function') return requestAnimationFrame(() => callback());
  return setTimeout(callback, 16) as unknown as number;
}

function cancelFrame(handle: number): void {
  if (typeof cancelAnimationFrame === 'function') cancelAnimationFrame(handle);
  else clearTimeout(handle as unknown as ReturnType<typeof setTimeout>);
}

/** rAF 合并器：滚动连续触发时每帧最多执行一次 */
export function createViewportScheduler(run: () => void, options: SchedulerOptions = {}): ViewportScheduler {
  const request = options.request ?? requestFrame;
  const cancel = options.cancel ?? cancelFrame;
  let handle: number | null = null;

  const tick = (): void => {
    handle = null;
    run();
  };

  return {
    schedule(): void {
      if (handle !== null) return;
      handle = request(tick);
    },
    cancel(): void {
      if (handle === null) return;
      const pending = handle;
      handle = null;
      cancel(pending);
    }
  };
}

export interface ViewportPluginOptions {
  bufferPx?: number;
  scrollerSelector?: string;
  request?: (callback: () => void) => number;
  cancel?: (handle: number) => void;
}

/**
 * 视口插件：监听滚动 / resize / 尺寸变化与文档变化，经 rAF 合并后写入 state。
 * 区间与上次一致时不 dispatch，避免滚动空转。
 */
export function createViewportPlugin(options: ViewportPluginOptions = {}): Plugin<ViewportRange> {
  const bufferPx = options.bufferPx ?? DECORATION_CONFIG.bufferPx;
  const selector = options.scrollerSelector ?? DEFAULT_SCROLLER_SELECTOR;

  return new Plugin<ViewportRange>({
    key: viewportPluginKey,
    state: {
      init: (_config, state) => ({
        from: 0,
        to: state.doc.content.size,
        full: true,
        version: 0
      }),
      apply(tr, previous) {
        const meta = tr.getMeta(viewportPluginKey) as ViewportRange | undefined;
        if (meta) return meta;
        // 文档变化先保留原区间并递增版本，插件 view 会在下一帧重新校准
        if (tr.docChanged) return { ...previous, version: previous.version + 1 };
        return previous;
      }
    },
    view(editorView) {
      const scroller = resolveScroller(editorView.dom, selector);

      const measure = (): void => {
        if (editorView.isDestroyed) return;
        const bounds = resolveViewportRange(editorView, bufferPx, scroller);
        const current = getViewport(editorView.state);
        if (!bounds.full && !current.full && current.from === bounds.from && current.to === bounds.to) {
          return;
        }
        if (bounds.full && current.full) return;
        editorView.dispatch(
          editorView.state.tr
            .setMeta(viewportPluginKey, { ...bounds, version: current.version + 1 })
            .setMeta('addToHistory', false)
        );
      };

      const scheduler = createViewportScheduler(measure, options);
      const onScroll = (): void => scheduler.schedule();
      const onResize = (): void => scheduler.schedule();

      scroller?.addEventListener('scroll', onScroll, { passive: true });
      const win = editorView.dom.ownerDocument.defaultView;
      win?.addEventListener('resize', onResize);
      const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(onResize) : null;
      observer?.observe(editorView.dom);

      scheduler.schedule();

      return {
        update(_view, previousState) {
          if (previousState.doc !== _view.state.doc) scheduler.schedule();
        },
        destroy() {
          scheduler.cancel();
          scroller?.removeEventListener('scroll', onScroll);
          win?.removeEventListener('resize', onResize);
          observer?.disconnect();
        }
      };
    }
  });
}
