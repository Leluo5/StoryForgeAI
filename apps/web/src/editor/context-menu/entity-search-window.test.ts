import { describe, expect, it } from 'vitest';
import {
  ENTITY_SEARCH_OVERSCAN,
  ENTITY_SEARCH_ROW_HEIGHT,
  ENTITY_SEARCH_VIRTUAL_THRESHOLD,
  ENTITY_SEARCH_VIEWPORT_FALLBACK,
  entitySearchScrollTopFor,
  entitySearchWindow
} from './entity-search-window';

// P1-13 · 实体搜索面板窗口化：阈值以下不改行为，以上窗口渲染且始终包含高亮项。

describe('entitySearchWindow', () => {
  it('命中数 ≤ 阈值：全量渲染、零占位、不窗口化（小菜单 DOM 与改造前一致）', () => {
    const atThreshold = entitySearchWindow(ENTITY_SEARCH_VIRTUAL_THRESHOLD, 0, 360, 0);
    expect(atThreshold).toEqual({
      start: 0,
      end: ENTITY_SEARCH_VIRTUAL_THRESHOLD,
      paddingTop: 0,
      paddingBottom: 0,
      totalHeight: ENTITY_SEARCH_VIRTUAL_THRESHOLD * ENTITY_SEARCH_ROW_HEIGHT,
      virtualized: false
    });
    const below = entitySearchWindow(10, 500, 360, 3);
    expect(below.virtualized).toBe(false);
    expect(below.end).toBe(10);
  });

  it('超过阈值：按 scrollTop 切窗 ± overscan，占位高度与总高一致', () => {
    const itemCount = 300;
    const scrollTop = 100 * ENTITY_SEARCH_ROW_HEIGHT; // 第 100 行起为可视首行
    const state = entitySearchWindow(itemCount, scrollTop, 360, 100);
    expect(state.virtualized).toBe(true);
    expect(state.start).toBe(100 - ENTITY_SEARCH_OVERSCAN);
    // 视口 360 / 36 = 10 行 + 下 overscan 5
    expect(state.end).toBe(100 + 10 + ENTITY_SEARCH_OVERSCAN);
    expect(state.paddingTop).toBe(state.start * ENTITY_SEARCH_ROW_HEIGHT);
    expect(state.paddingBottom).toBe((itemCount - state.end) * ENTITY_SEARCH_ROW_HEIGHT);
    expect(state.paddingTop + state.paddingBottom + (state.end - state.start) * ENTITY_SEARCH_ROW_HEIGHT).toBe(
      state.totalHeight
    );
  });

  it('键盘移动领先于滚动事件：以高亮为锚重开窗口（仍含 overscan）', () => {
    // scrollTop 仍在顶部，但 End 把高亮推到最后一行
    const state = entitySearchWindow(300, 0, 360, 299);
    expect(state.virtualized).toBe(true);
    expect(state.start).toBe(299 - ENTITY_SEARCH_OVERSCAN);
    expect(state.end).toBe(300);
    expect(state.paddingTop).toBe(state.start * ENTITY_SEARCH_ROW_HEIGHT);
  });

  it('边界：0 条、1 条、非法 scrollTop 与 0 高度兜底', () => {
    expect(entitySearchWindow(0, 0, 0, 0)).toEqual({
      start: 0,
      end: 0,
      paddingTop: 0,
      paddingBottom: 0,
      totalHeight: 0,
      virtualized: false
    });
    const single = entitySearchWindow(1, -5, 0, 99);
    expect(single.start).toBe(0);
    expect(single.end).toBe(1);
    expect(single.virtualized).toBe(false);
    // 0 高度 → CSS 上限兜底 360：视口 10 行 + 下 overscan 5 = 15 行
    const overflow = entitySearchWindow(300, 0, 0, 0);
    expect(overflow.virtualized).toBe(true);
    expect(overflow.end).toBe(10 + ENTITY_SEARCH_OVERSCAN);
    expect(overflow.end).toBeLessThanOrEqual(300);
    expect(ENTITY_SEARCH_VIEWPORT_FALLBACK).toBe(360);
  });
});

describe('entitySearchScrollTopFor', () => {
  const viewport = 360;
  const rowHeight = ENTITY_SEARCH_ROW_HEIGHT;

  it('行在视口下方 → 滚到「行底 − 视口高」', () => {
    const index = 100;
    const expected = index * rowHeight + rowHeight - viewport;
    expect(entitySearchScrollTopFor(index, 0, viewport, 300 * rowHeight)).toBe(expected);
  });

  it('行在视口上方 → 滚到行顶', () => {
    const index = 2;
    const current = 50 * rowHeight;
    expect(entitySearchScrollTopFor(index, current, viewport, 300 * rowHeight)).toBe(index * rowHeight);
  });

  it('行已在视口内 → 保持当前 scrollTop', () => {
    const index = 10;
    const current = 9 * rowHeight;
    expect(entitySearchScrollTopFor(index, current, viewport, 300 * rowHeight)).toBe(current);
  });

  it('总高不足视口时不产生负值', () => {
    expect(entitySearchScrollTopFor(50, 0, 3600, 60 * rowHeight)).toBe(0);
  });
});
