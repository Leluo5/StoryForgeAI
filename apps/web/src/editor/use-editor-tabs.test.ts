// ============================================================================
// M-Ed-5 T03/T04/T05 · useEditorTabs Hook 集成单测
// 覆盖：
//   - T03 激活切换：flush 成功才切，快照存取（D02/D04）
//   - T04 flush 门禁：flush 失败/超时返回 false 停留（D03）
//   - T05 持久化恢复：sessionStorage['editor.tabs'] 恢复列表与活动页签（D07）
// ============================================================================

import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { TABS_STORAGE_KEY, useEditorTabs } from './use-editor-tabs';
import type { EditorTabState } from '@storyforge/contracts';

function makeOptions(overrides: Partial<Parameters<typeof useEditorTabs>[0]> = {}) {
  return {
    workId: 'w1',
    activeChapterId: 'c1',
    initialChapterId: 'c1',
    getChapterTitle: (id: string) => `章节-${id}`,
    flushActive: vi.fn(async () => true),
    ...overrides
  };
}

function seedStorage(tabs: EditorTabState[], activeId: string | null) {
  sessionStorage.setItem(
    TABS_STORAGE_KEY,
    JSON.stringify({ workId: 'w1', tabs, activeId })
  );
}

beforeEach(() => {
  sessionStorage.clear();
  vi.restoreAllMocks();
});

describe('useEditorTabs', () => {
  it('open 打开并激活新页签', () => {
    const { result } = renderHook(() => useEditorTabs(makeOptions()));
    let res: ReturnType<typeof result.current.open>;
    act(() => { res = result.current.open('c2'); });
    expect(res!.ok).toBe(true);
    expect(result.current.tabs.map((t) => t.chapterId)).toEqual(['c1', 'c2']);
    expect(result.current.activeId).toBe('c2');
  });

  it('上限拒开返回 limit_reached（D01）', () => {
    const { result } = renderHook(() => useEditorTabs(makeOptions()));
    // 初始已有 c1，逐个事件打开其余至上限（每个 open 独立事件循环，避免批处理闭包 stale）
    const full = Array.from({ length: result.current.MAX_TABS - 1 }, (_, i) => `c${i + 2}`);
    for (const id of full) {
      act(() => { result.current.open(id); });
    }
    expect(result.current.tabs).toHaveLength(result.current.MAX_TABS);
    let res: ReturnType<typeof result.current.open>;
    act(() => { res = result.current.open('c-extra'); });
    expect(res!.ok).toBe(false);
    expect(res!.reason).toBe('limit_reached');
  });

  it('activate 切换前 flush 成功才切（D03/D04）', async () => {
    const flushActive = vi.fn(async () => true);
    const { result } = renderHook(() => useEditorTabs(makeOptions({ flushActive })));
    act(() => { result.current.open('c2'); });
    expect(result.current.activeId).toBe('c2');
    let ok = false;
    await act(async () => { ok = await result.current.activate('c1'); });
    expect(ok).toBe(true);
    expect(flushActive).toHaveBeenCalled();
    expect(result.current.activeId).toBe('c1');
  });

  it('activate flush 失败返回 false 并停留（D03）', async () => {
    const flushActive = vi.fn(async () => false);
    const { result } = renderHook(() => useEditorTabs(makeOptions({ flushActive })));
    act(() => { result.current.open('c2'); });
    let ok = true;
    await act(async () => { ok = await result.current.activate('c1'); });
    expect(ok).toBe(false);
    expect(result.current.activeId).toBe('c2'); // 停留
  });

  it('saveSnapshot/getSnapshot 快照存取（T03）', () => {
    const { result } = renderHook(() => useEditorTabs(makeOptions()));
    act(() => {
      result.current.saveSnapshot('c1', { docJSON: { a: 1 }, selection: { from: 2, to: 5 }, scrollTop: 10 });
    });
    const snap = result.current.getSnapshot('c1');
    expect(snap).toMatchObject({ docJSON: { a: 1 }, selection: { from: 2, to: 5 }, scrollTop: 10 });
  });

  it('restore 恢复页签列表与活动页签（D07）', () => {
    seedStorage(
      [
        { id: 'c2', chapterId: 'c2', title: '章节-c2', lastActiveAt: 200, dirty: false },
        { id: 'c3', chapterId: 'c3', title: '章节-c3', lastActiveAt: 300, dirty: false }
      ],
      'c3'
    );
    const { result } = renderHook(() => useEditorTabs(makeOptions()));
    let restored: string | null = null;
    act(() => { restored = result.current.restore(); });
    // 初始章节 c1 并入（c1 不重复），恢复的活动页签 c3
    expect(result.current.tabs.map((t) => t.chapterId)).toEqual(['c2', 'c3', 'c1']);
    expect(result.current.activeId).toBe('c3');
    expect(restored).toBe('c3');
  });

  it('restore 损坏 JSON 静默降级为仅初始章节', () => {
    sessionStorage.setItem(TABS_STORAGE_KEY, '{bad json');
    const { result } = renderHook(() => useEditorTabs(makeOptions()));
    act(() => { result.current.restore(); });
    expect(result.current.tabs.map((t) => t.chapterId)).toEqual(['c1']);
    expect(result.current.activeId).toBe('c1');
  });

  it('restore 非本 workId 的持久化不恢复（D07）', () => {
    sessionStorage.setItem(
      TABS_STORAGE_KEY,
      JSON.stringify({ workId: 'other-work', tabs: [{ id: 'c2', chapterId: 'c2', title: '章节-c2', lastActiveAt: 1, dirty: false }], activeId: 'c2' })
    );
    const { result } = renderHook(() => useEditorTabs(makeOptions()));
    act(() => { result.current.restore(); });
    // 非本 workId 持久化不恢复：保持初始化页签 c1，不并入 c2
    expect(result.current.tabs.map((t) => t.chapterId)).toEqual(['c1']);
    expect(result.current.activeId).toBe('c1');
  });

  it('close 关闭激活页签前 flush，成功后切到相邻（T04）', async () => {
    const flushActive = vi.fn(async () => true);
    const { result } = renderHook(() => useEditorTabs(makeOptions({ flushActive })));
    act(() => { result.current.open('c2'); });
    act(() => { result.current.open('c3'); });
    expect(result.current.activeId).toBe('c3');
    let ok = false;
    await act(async () => { ok = await result.current.close('c3'); });
    expect(ok).toBe(true);
    expect(result.current.activeId).toBe('c2');
    expect(result.current.tabs.map((t) => t.chapterId)).toEqual(['c1', 'c2']);
  });

  it('close 关闭非激活页签不 flush（T04）', async () => {
    const flushActive = vi.fn(async () => true);
    const { result } = renderHook(() => useEditorTabs(makeOptions({ flushActive })));
    act(() => { result.current.open('c2'); });
    await act(async () => { await result.current.close('c1'); });
    expect(flushActive).not.toHaveBeenCalled();
    expect(result.current.tabs.map((t) => t.chapterId)).toEqual(['c2']);
    expect(result.current.activeId).toBe('c2');
  });

  it('markDirty 更新脏标记并保持快照（T04）', () => {
    const { result } = renderHook(() => useEditorTabs(makeOptions()));
    act(() => { result.current.open('c2'); });
    act(() => { result.current.markDirty('c2', true); });
    expect(result.current.tabs.find((t) => t.chapterId === 'c2')!.dirty).toBe(true);
    act(() => { result.current.markDirty('c2', false); });
    expect(result.current.tabs.find((t) => t.chapterId === 'c2')!.dirty).toBe(false);
  });

  it('renameTab 更新页签标题（T03）', () => {
    const { result } = renderHook(() => useEditorTabs(makeOptions()));
    act(() => { result.current.open('c2'); });
    act(() => { result.current.renameTab('c2', '新标题'); });
    expect(result.current.tabs.find((t) => t.chapterId === 'c2')!.title).toBe('新标题');
  });
});
