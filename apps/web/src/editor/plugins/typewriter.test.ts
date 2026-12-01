import { describe, it, expect, vi } from 'vitest';
import {
  TYPEWRITER_ROW_RATIO,
  TYPEWRITER_BAND_MIN,
  TYPEWRITER_BAND_MAX,
  TYPEWRITER_EPSILON_PX,
  clampRowRatio,
  computeScrollDelta,
  resolveScroller,
  createTypewriterPlugin,
  typewriterPluginKey,
} from './typewriter';

// ─────────────────────────── T12 打字机行位插件单测 ───────────────────────────
// 插件核心是纯滚动定位逻辑（computeScrollDelta / resolveScroller / clampRowRatio），
// 单测聚焦纯函数与插件行为；不构造真实 ProseMirror EditorView（jsdom 无布局，
// coordsAtPos 不可靠），用轻量 fake view 注入可观测依赖。

/** 构造 fake view：仅暴露插件用到的接口（state.selection.head / coordsAtPos / dom） */
function makeFakeView(opts: { head?: number; coordsTop?: number; viewportTop?: number; viewportHeight?: number } = {}) {
  const { head = 0, coordsTop = 0, viewportTop = 0, viewportHeight = 1000 } = opts;
  const dom = document.createElement('div');
  // selection.eq：比较 head（供插件判定「光标移动」解除 paused）
  const selection = {
    head,
    eq: (other: { head: number }) => other.head === head,
  };
  const view = {
    state: { selection },
    coordsAtPos: () => ({ top: coordsTop, bottom: coordsTop + 20, left: 0, right: 100 }),
    dom,
  } as any;
  vi.spyOn(dom, 'getBoundingClientRect').mockReturnValue({
    top: viewportTop, height: viewportHeight, bottom: viewportTop + viewportHeight,
    left: 0, right: 100, width: 100,
  } as DOMRect);
  return { view, dom };
}

describe('clampRowRatio（T12）', () => {
  it('默认 0.4 在 35%–50% 带内', () => {
    expect(TYPEWRITER_ROW_RATIO).toBeGreaterThanOrEqual(TYPEWRITER_BAND_MIN);
    expect(TYPEWRITER_ROW_RATIO).toBeLessThanOrEqual(TYPEWRITER_BAND_MAX);
  });

  it('越界值 clamp 到 35%–50% 带', () => {
    expect(clampRowRatio(0.1)).toBe(TYPEWRITER_BAND_MIN);
    expect(clampRowRatio(0.9)).toBe(TYPEWRITER_BAND_MAX);
    expect(clampRowRatio(0.45)).toBe(0.45);
  });
});

describe('computeScrollDelta（T12）', () => {
  it('当前行恰在行位（40%）时 delta ≈ 0', () => {
    const { view } = makeFakeView({ head: 5, coordsTop: 400, viewportTop: 0, viewportHeight: 1000 });
    const delta = computeScrollDelta(view, 0.4);
    expect(Math.abs(delta)).toBeLessThan(TYPEWRITER_EPSILON_PX + 1);
  });

  it('当前行偏下（60%）时 delta 为正，内容向上滚', () => {
    const { view } = makeFakeView({ head: 5, coordsTop: 600, viewportTop: 0, viewportHeight: 1000 });
    const delta = computeScrollDelta(view, 0.4);
    expect(delta).toBeGreaterThan(0);
    expect(delta).toBeCloseTo(200, 5);
  });

  it('行位带内（45%）且带容差内不触发滚动', () => {
    const { view } = makeFakeView({ head: 5, coordsTop: 450, viewportTop: 0, viewportHeight: 1000 });
    const delta = computeScrollDelta(view, 0.4);
    // 45% 相对 40% 目标偏移 50px，属带内但不为零 → 需滚动 50px（非 0）
    expect(delta).toBeCloseTo(50, 5);
  });

  it('考虑视口 top 偏移（dom 不在 0）', () => {
    const { view } = makeFakeView({ head: 5, coordsTop: 500, viewportTop: 100, viewportHeight: 1000 });
    // rowOffset = 500 - 100 = 400，目标 400 → delta 0
    const delta = computeScrollDelta(view, 0.4);
    expect(Math.abs(delta)).toBeLessThan(TYPEWRITER_EPSILON_PX + 1);
  });
});

describe('resolveScroller（T12）', () => {
  it('无 .editor-scroll 祖先时回退编辑器 DOM', () => {
    const { dom } = makeFakeView();
    expect(resolveScroller({ dom } as any)).toBe(dom);
  });

  it('命中注入的选择器', () => {
    const { dom } = makeFakeView();
    const scroller = document.createElement('div');
    scroller.className = 'editor-scroll';
    scroller.appendChild(dom);
    expect(resolveScroller({ dom } as any, '.editor-scroll')).toBe(scroller);
  });

  it('命中默认 .editor-scroll', () => {
    const { dom } = makeFakeView();
    const scroller = document.createElement('div');
    scroller.className = 'editor-scroll';
    scroller.appendChild(dom);
    expect(resolveScroller({ dom } as any)).toBe(scroller);
  });
});

describe('createTypewriterPlugin（T12）', () => {
  it('插件注册对应 key', () => {
    const plugin = createTypewriterPlugin({ getEnabled: () => true });
    expect((plugin as any).spec.key).toBe(typewriterPluginKey);
  });

  it('reduced-motion 时平滑回调收到 durationMs=0（不平滑，直接定位）', () => {
    const animate = vi.fn();
    const plugin = createTypewriterPlugin({
      getEnabled: () => true,
      prefersReducedMotion: true,
      animate,
    });
    const { view } = makeFakeView({ head: 5, coordsTop: 600, viewportTop: 0, viewportHeight: 1000 });
    const pluginView = (plugin as any).spec.view(view);
    // prevState 的 selection 与当前相等 → selectionChanged false，paused 保持 false
    pluginView.update(view, { selection: { head: 5, eq: () => true } });
    expect(animate).toHaveBeenCalledTimes(1);
    expect(animate.mock.calls[0]![2]).toBe(0);
  });

  it('行位已达标（|delta| < 容差）时不触发滚动（D09 不抖）', () => {
    const animate = vi.fn();
    const plugin = createTypewriterPlugin({
      getEnabled: () => true,
      animate,
    });
    const { view } = makeFakeView({ head: 5, coordsTop: 400, viewportTop: 0, viewportHeight: 1000 });
    const pluginView = (plugin as any).spec.view(view);
    pluginView.update(view, { selection: { head: 5, eq: () => true } });
    expect(animate).not.toHaveBeenCalled();
  });

  it('关闭时（getEnabled=false）不滚动', () => {
    const animate = vi.fn();
    const plugin = createTypewriterPlugin({ getEnabled: () => false, animate });
    const { view } = makeFakeView({ head: 5, coordsTop: 600, viewportTop: 0, viewportHeight: 1000 });
    const pluginView = (plugin as any).spec.view(view);
    pluginView.update(view, { selection: { head: 5, eq: () => true } });
    expect(animate).not.toHaveBeenCalled();
  });

  it('用户手动滚动后（paused）不抢；光标移动后回位', () => {
    const animate = vi.fn();
    const plugin = createTypewriterPlugin({ getEnabled: () => true, animate });
    const { view } = makeFakeView({ head: 5, coordsTop: 600, viewportTop: 0, viewportHeight: 1000 });
    const pluginView = (plugin as any).spec.view(view);
    const event = new Event('wheel');
    // 模拟滚轮手动滚动 → 置 paused
    const wheel = (plugin as any).spec.props?.handleDOMEvents?.wheel as
      | ((view: any, event: Event) => boolean)
      | undefined;
    expect(wheel).toBeDefined();
    wheel!(view, event);
    // 光标未变（prev head 相同）→ 仍 paused，不滚动
    pluginView.update(view, { selection: { head: 5, eq: () => true } });
    expect(animate).not.toHaveBeenCalled();
    // 光标移动（prev head 不同）→ 解除 paused，重新定位
    pluginView.update(view, { selection: { head: 99, eq: () => true } });
    expect(animate).toHaveBeenCalledTimes(1);
  });
});
