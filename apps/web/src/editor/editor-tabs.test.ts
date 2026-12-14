// ============================================================================
// M-Ed-5 T01 · 页签状态模型单测
// 覆盖：打开/关闭/激活/脏标记/上限/淘汰/恢复/关闭其他与右侧
// ============================================================================

import { describe, expect, it, vi } from 'vitest';
import {
  MAX_TABS,
  activateTab,
  closeOthers,
  closeTab,
  closeToRight,
  hasDirty,
  openTab,
  restoreTabs,
  setDirty,
  setTabTitle
} from './editor-tabs';
import type { EditorTabState } from '@storyforge/contracts';

function tab(id: string, overrides: Partial<EditorTabState> = {}): EditorTabState {
  return {
    id,
    chapterId: id,
    title: `章节-${id}`,
    lastActiveAt: 1000 + Number(id),
    dirty: false,
    ...overrides
  };
}

describe('openTab', () => {
  it('空集合打开第一个页签并激活', () => {
    const r = openTab([], null, 'c1', '第一章');
    expect(r.tabs).toHaveLength(1);
    expect(r.activeId).toBe('c1');
    expect(r.rejected).toBeUndefined();
  });

  it('已存在则仅激活不新增', () => {
    const init = [tab('c1'), tab('c2')];
    const r = openTab(init, 'c1', 'c1', '第一章');
    expect(r.tabs).toHaveLength(2);
    expect(r.activeId).toBe('c1');
  });

  it('超过上限拒开并返回 limit_reached', () => {
    const init = Array.from({ length: MAX_TABS }, (_, i) => tab(`c${i}`));
    const r = openTab(init, 'c0', 'c-new', '新章节');
    expect(r.tabs).toHaveLength(MAX_TABS);
    expect(r.rejected).toBe('limit_reached');
    expect(r.activeId).toBe('c0');
  });
});

describe('closeTab', () => {
  it('关闭非激活页签保留当前激活', () => {
    const init = [tab('c1'), tab('c2'), tab('c3')];
    const r = closeTab(init, 'c2', 'c1');
    expect(r.tabs.map((t) => t.id)).toEqual(['c2', 'c3']);
    expect(r.activeId).toBe('c2');
  });

  it('关闭激活页签激活右侧相邻', () => {
    const init = [tab('c1'), tab('c2'), tab('c3')];
    const r = closeTab(init, 'c1', 'c1');
    expect(r.activeId).toBe('c2');
  });

  it('关闭最右侧激活页签激活左侧相邻', () => {
    const init = [tab('c1'), tab('c2'), tab('c3')];
    const r = closeTab(init, 'c3', 'c3');
    expect(r.activeId).toBe('c2');
  });

  it('关闭最后一个页签激活置空', () => {
    const r = closeTab([tab('c1')], 'c1', 'c1');
    expect(r.tabs).toHaveLength(0);
    expect(r.activeId).toBeNull();
  });

  it('关闭不存在的页签无副作用', () => {
    const init = [tab('c1')];
    const r = closeTab(init, 'c1', 'missing');
    expect(r.tabs).toEqual(init);
    expect(r.activeId).toBe('c1');
  });
});

describe('activateTab', () => {
  it('更新 lastActiveAt 且保持顺序', () => {
    const now = Date.now();
    vi.spyOn(Date, 'now').mockReturnValue(now);
    const init = [tab('c1', { lastActiveAt: 1 }), tab('c2', { lastActiveAt: 2 })];
    const next = activateTab(init, 'c1');
    expect(next[0]!.lastActiveAt).toBe(now);
    expect(next.map((t) => t.id)).toEqual(['c1', 'c2']);
    vi.restoreAllMocks();
  });
});

describe('setDirty / setTabTitle / hasDirty', () => {
  it('设置脏标记', () => {
    const next = setDirty([tab('c1')], 'c1', true);
    expect(next[0]!.dirty).toBe(true);
  });
  it('更新标题', () => {
    const next = setTabTitle([tab('c1')], 'c1', '新标题');
    expect(next[0]!.title).toBe('新标题');
  });
  it('hasDirty 识别任意脏页签', () => {
    expect(hasDirty([tab('c1'), tab('c2', { dirty: true })])).toBe(true);
    expect(hasDirty([tab('c1')])).toBe(false);
  });
});

describe('restoreTabs', () => {
  it('非法输入返回空', () => {
    expect(restoreTabs(null).tabs).toHaveLength(0);
    expect(restoreTabs('not-array').tabs).toHaveLength(0);
    expect(restoreTabs({}).tabs).toHaveLength(0);
  });

  it('恢复并去重章节', () => {
    const raw = [
      tab('c1', { lastActiveAt: 3 }),
      tab('c2', { lastActiveAt: 2 }),
      tab('c1', { lastActiveAt: 1 })
    ];
    const r = restoreTabs(raw);
    expect(r.tabs.map((t) => t.id)).toEqual(['c1', 'c2']);
    expect(r.activeId).toBe('c1');
  });

  it('超过上限保留最活跃的 8 个并激活最近活跃', () => {
    const raw = Array.from({ length: 12 }, (_, i) => tab(`c${i}`, { lastActiveAt: i }));
    const r = restoreTabs(raw);
    expect(r.tabs).toHaveLength(MAX_TABS);
    // 保留 lastActiveAt 最大的 8 个：c4–c11
    expect(r.tabs.map((t) => t.id)).toEqual(['c4', 'c5', 'c6', 'c7', 'c8', 'c9', 'c10', 'c11']);
    // 激活最近活跃（lastActiveAt=11 → c11）
    expect(r.activeId).toBe('c11');
  });
});

describe('closeOthers / closeToRight', () => {
  it('关闭其他保留指定页签', () => {
    const init = [tab('c1'), tab('c2'), tab('c3')];
    const r = closeOthers(init, 'c2');
    expect(r.tabs.map((t) => t.id)).toEqual(['c2']);
    expect(r.closed.map((t) => t.id)).toEqual(['c1', 'c3']);
  });
  it('关闭右侧保留 index 及之前', () => {
    const init = [tab('c1'), tab('c2'), tab('c3')];
    const r = closeToRight(init, 'c1');
    expect(r.tabs.map((t) => t.id)).toEqual(['c1']);
    expect(r.closed.map((t) => t.id)).toEqual(['c2', 'c3']);
  });
});
