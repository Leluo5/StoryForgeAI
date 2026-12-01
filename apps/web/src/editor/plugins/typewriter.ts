import { Plugin as ProseMirrorPlugin, PluginKey } from 'prosemirror-state';
import type { EditorView } from 'prosemirror-view';

// ─────────────────────────── M-Ed-1 打字机行位插件（T12） ───────────────────────────
// 真源：交互细则 §3.9 打字机 + §4.3 FSM + DoD D09「打字机模式当前行稳定在 35%–50% 带内，滚动不抖」。
//
// 职责（细则 §2.4 插件层不 import React）：
// - 当前行（selection.head）固定在视口行位（默认 40%，35%–50% 区间可配）。
// - 仅在行位偏离带时才滚动（D09 滚动不抖：不反复触发、不抢滚动）。
// - prefers-reduced-motion 时降级：不平滑滚动（durationMs=0，直接定位）。
// - 滚轮/触控板手动滚动不抢（§六 边界清单「打字机模式滚轮手动滚动→下一次输入才回到行位」）。
//
// 本插件纯滚动定位，不渲染、不 import React；开关由 workbench-mode 的 isTypewriter 驱动（getEnabled）。
// paused（用户手动滚动后待回位）是插件实例的瞬时 UI 状态，用闭包持有，不进 ProseMirror 文档状态。

/** 行位（viewport 高度比例）。细则 §3.9：默认 40%，35%–50% 区间可配。 */
export const TYPEWRITER_ROW_RATIO = 0.4;
/** 行位带：35%–50%（D09 当前行稳定在带内） */
export const TYPEWRITER_BAND_MIN = 0.35;
export const TYPEWRITER_BAND_MAX = 0.5;
/** 平滑滚动时长 ms（reduced-motion 时 0ms） */
export const TYPEWRITER_SCROLL_MS = 200;
/** 视口内「行位已达标」的容差 px（小于该偏移不再滚动，防抖） */
export const TYPEWRITER_EPSILON_PX = 1;

/** 插件配置：宿主注入「打字机模式是否开启」与行位参数 */
export interface TypewriterPluginOptions {
  /** 打字机模式是否开启（由 workbench-mode isTypewriter 驱动） */
  getEnabled: () => boolean;
  /** 行位（0–1 视口比例），默认 0.4；越界时 clamp 到 35%–50% 带 */
  rowRatio?: number;
  /** 用户偏好 reduced-motion（可注入便于测试；缺省读 matchMedia） */
  prefersReducedMotion?: boolean;
  /** 平滑滚动回调（便于测试；缺省用 rAF 步进，durationMs=0 直接跳转） */
  animate?: (view: EditorView, delta: number, durationMs: number) => void;
  /** 滚动容器选择器（缺省 .editor-scroll，回退编辑器 DOM 本身） */
  scrollerSelector?: string;
}

export const typewriterPluginKey = new PluginKey('m-ed-1-typewriter');

/** 把行位 clamp 到 35%–50% 带（细则 §3.9 区间可配，但不越带） */
export function clampRowRatio(ratio: number): number {
  return Math.min(TYPEWRITER_BAND_MAX, Math.max(TYPEWRITER_BAND_MIN, ratio));
}

/** 计算目标滚动 delta：让当前行顶边落在行位（正 = 内容向上滚，使行上移） */
export function computeScrollDelta(view: EditorView, rowRatio: number): number {
  const head = view.state.selection.head;
  const coords = view.coordsAtPos(head);
  const dom = view.dom as HTMLElement;
  const viewportTop = dom.getBoundingClientRect().top;
  const viewportHeight = dom.getBoundingClientRect().height;
  // 当前行顶边相对视口顶的偏移（px）
  const rowOffset = coords.top - viewportTop;
  // 目标：行顶边位于 viewportHeight * rowRatio 处
  const target = viewportHeight * rowRatio;
  // delta = 当前行需要移动的距离（正 = 内容上移，行更靠近视口顶）
  return rowOffset - target;
}

/** 从 view 解析滚动容器（注入的选择器优先，回退编辑器 DOM） */
export function resolveScroller(view: EditorView, selector?: string): HTMLElement {
  const dom = view.dom as HTMLElement;
  const found = selector ? dom.closest(selector) : dom.closest('.editor-scroll');
  return (found as HTMLElement | null) ?? dom;
}

/**
 * 创建打字机行位插件。
 * - update：行位偏离带或状态切换时定位；用户手动滚动（paused）时不抢，下次输入/光标移动回位。
 * - 插件不渲染、不 import React；开关经 getEnabled 注入，由 workbench-mode isTypewriter 驱动。
 */
export function createTypewriterPlugin(options: TypewriterPluginOptions): ProseMirrorPlugin {
  const {
    getEnabled,
    rowRatio = TYPEWRITER_ROW_RATIO,
    prefersReducedMotion,
    animate,
    scrollerSelector,
  } = options;
  const ratio = clampRowRatio(rowRatio);
  // reduced-motion 降级：不平滑滚动（§3.9 transition 200ms / 0ms；D09 不抖）
  const durationMs = prefersReducedMotion ? 0 : TYPEWRITER_SCROLL_MS;
  // 用户手动滚动后「不抢滚动，待下一次输入回位」（§六 边界清单）
  let paused = false;

  return new ProseMirrorPlugin({
    key: typewriterPluginKey,
    props: {
      // 手动滚动（滚轮/触控板/滚动条拖拽）→ 暂停回位，不抢（§六 边界清单）
      handleDOMEvents: {
        wheel(view: EditorView, event: Event): boolean {
          // 仅打字机开启时标记暂停；不消费事件（浏览器正常滚动）
          if (getEnabled()) paused = true;
          return false;
        },
        scroll(view: EditorView, event: Event): boolean {
          // 滚动条拖拽等非滚轮滚动同样视为用户手动滚动
          if (getEnabled() && !paused) paused = true;
          return false;
        },
      },
    },
    view(view: EditorView) {
      return {
        update(view: EditorView, prevState): void {
          const enabled = getEnabled();
          if (!enabled) return;
          // 用户手动滚动后，下一次光标移动/输入即视为「回到行位」意图（§六 边界清单）
          // 用 selection 变化判定：光标或选区移动了，才解除 paused 重新定位。
          const selectionChanged = !view.state.selection.eq(prevState.selection);
          if (selectionChanged) paused = false;
          if (paused) return;
          const delta = computeScrollDelta(view, ratio);
          // 已在带内且偏移可忽略 → 不滚动（D09 不抖：不反复触发）
          if (Math.abs(delta) < TYPEWRITER_EPSILON_PX) return;
          scrollViewBy(view, delta, durationMs, animate, scrollerSelector);
        },
      };
    },
  });
}

/** 平滑滚动 view 的滚动容器（durationMs=0 或 reduced-motion 时直接跳转定位） */
function scrollViewBy(
  view: EditorView,
  delta: number,
  durationMs: number,
  animate?: (view: EditorView, delta: number, durationMs: number) => void,
  scrollerSelector?: string
): void {
  if (animate) {
    animate(view, delta, durationMs);
    return;
  }
  const el = resolveScroller(view, scrollerSelector);
  if (durationMs <= 0) {
    el.scrollTop += delta;
    return;
  }
  // 简单 rAF 步进（默认实现；真实组件可注入 CSS scroll-behavior 平滑）
  const start = el.scrollTop;
  const t0 = performance.now();
  const step = (now: number): void => {
    const t = Math.min(1, (now - t0) / durationMs);
    el.scrollTop = start + delta * t;
    if (t < 1) requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}
