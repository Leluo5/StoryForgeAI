// ============================================================================
// M-Ed-5 T02/T03/T04/T05 · 多页签编辑核心 Hook
// 依据：docs/04-功能交付档案/M-Ed-5-多页签编辑/02-技术方案.md §三 §四 §六 §七
//
// 设计要点：
//   - 前台单视图：只有 activeId 的页签挂载 EditorPane，其余页签仅保留快照
//     （docJSON/selection/scrollTop/dirty），不占渲染资源（D02/D10）。
//   - 切换前 flush：activateTab/closeTab 先 flushAndWait({timeoutMs:2000})，
//     成功才切；失败提示并停留（D03/D05）。
//   - 关闭脏页签：先确认（D06），关闭后回到相邻页签。
//   - 持久化：sessionStorage['editor.tabs'] 仅存 {id,chapterId,title,lastActiveAt}，
//     不含文档正文（D07 只要求恢复页签列表与活动页签）。
//
// 本 Hook 只管理「页签集合 + 快照 + 持久化」；实际 writer/EditorPane 的挂载与
// flush 对接由调用方（WorkbenchPage）负责，通过返回值回调协作。
// ============================================================================

import type { EditorTabState } from '@storyforge/contracts';
import { useCallback, useRef, useState } from 'react';
import {
  activateTab as activateTabPure,
  closeTab as closeTabPure,
  openTab,
  restoreTabs,
  setDirty as setDirtyPure,
  setTabTitle as setTabTitlePure,
  MAX_TABS
} from './editor-tabs';

/** 页签快照（后台页签保留的最小视图状态，不挂视图） */
export interface TabViewState {
  /** 文档 JSON（用于切回时注入 EditorPane.initialDocument） */
  docJSON: unknown;
  /** 选区 */
  selection: { from: number; to: number } | null;
  /** 滚动位置 */
  scrollTop: number;
}

export interface EditorTabSnapshot extends TabViewState {
  dirty: boolean;
}

/** 持久化键（技术方案 §七：首版 sessionStorage['editor.tabs']，不双写） */
export const TABS_STORAGE_KEY = 'editor.tabs';
/** 切换前 flush 超时（方案 §四：2s） */
export const SWITCH_FLUSH_TIMEOUT_MS = 2000;

interface UseEditorTabsOptions {
  workId: string;
  /** 当前激活章节 id（由外层 writer 持有） */
  activeChapterId: string | null;
  /** 初始章节（首次深链/单页签回退） */
  initialChapterId: string | null;
  /** 打开章节时获取标题 */
  getChapterTitle: (chapterId: string) => string;
  /** 切换前 flush 当前激活页签；返回 true 表示可切 */
  flushActive: () => Promise<boolean>;
}

export function useEditorTabs(options: UseEditorTabsOptions) {
  const { workId, activeChapterId, initialChapterId, getChapterTitle, flushActive } = options;
  // 初始化即以 initialChapterId 为首个页签（硬约束：:chapterId 恒等于 active 页签；
  // 多页签首次进入页签栏至少显示当前章节；单页签回退亦由调用方按 chapterId 渲染）。
  const [tabs, setTabs] = useState<EditorTabState[]>(() =>
    initialChapterId
      ? [{ id: initialChapterId, chapterId: initialChapterId, title: getChapterTitle(initialChapterId), lastActiveAt: Date.now(), dirty: false }]
      : []
  );
  const [activeId, setActiveId] = useState<string | null>(initialChapterId);
  /** 每页签快照（docJSON/selection/scrollTop/dirty）；后台页签保留，前台页签在切换时写入 */
  const snapshots = useRef<Map<string, EditorTabSnapshot>>(new Map());
  /** 是否已从 sessionStorage 恢复 */
  const restored = useRef(false);

  /** 持久化页签列表（D07：仅 id/chapterId/title/lastActiveAt，不含文档） */
  const persist = useCallback((next: EditorTabState[], nextActiveId: string | null) => {
    const payload = next.map((t) => ({
      id: t.id,
      chapterId: t.chapterId,
      title: t.title,
      lastActiveAt: t.lastActiveAt
    }));
    try {
      sessionStorage.setItem(TABS_STORAGE_KEY, JSON.stringify({ workId, tabs: payload, activeId: nextActiveId }));
    } catch {
      // sessionStorage 满/禁用时静默降级：页签仍在内存，仅不跨刷新
    }
  }, [workId]);

  /** 恢复页签（D07）：刷新后恢复列表与活动页签；仅恢复同一 workId 的页签。
   *  返回恢复后的活动页签 id（无恢复/降级时返回 null），调用方据此维持 URL 与 active 页签一致。 */
  const restore = useCallback((): string | null => {
    if (restored.current) return null;
    restored.current = true;
    try {
      const raw = sessionStorage.getItem(TABS_STORAGE_KEY);
      if (!raw) return null;
      const parsed = JSON.parse(raw) as { workId?: string; tabs?: unknown; activeId?: string | null };
      if (parsed.workId !== workId || !Array.isArray(parsed.tabs)) return null;
      const { tabs: restoredTabs, activeId: restoredActive } = restoreTabs(parsed.tabs);
      // 只恢复该作品下、且与当前 workId 匹配的页签；初始章节缺失时并入
      const filtered = restoredTabs.filter((t) => t.chapterId !== initialChapterId);
      const withInitial = initialChapterId
        ? [...filtered, { id: initialChapterId, chapterId: initialChapterId, title: getChapterTitle(initialChapterId), lastActiveAt: Date.now(), dirty: false }]
        : filtered;
      const nextActive = restoredActive && withInitial.some((t) => t.id === restoredActive)
        ? restoredActive
        : withInitial[0]?.id ?? null;
      setTabs(withInitial);
      setActiveId(nextActive);
      return nextActive;
    } catch {
      // JSON 损坏时静默降级为仅当前章节
      if (initialChapterId) {
        setTabs([{ id: initialChapterId, chapterId: initialChapterId, title: getChapterTitle(initialChapterId), lastActiveAt: Date.now(), dirty: false }]);
        setActiveId(initialChapterId);
        return initialChapterId;
      }
      return null;
    }
  }, [workId, initialChapterId, getChapterTitle]);

  /** 打开页签（章节树点击）：已存在则激活；未满则追加；满则拒开提示（D01/D05） */
  const open = useCallback((chapterId: string): { ok: boolean; reason?: 'limit_reached' } => {
    const title = getChapterTitle(chapterId);
    const result = openTab(tabs, activeId, chapterId, title);
    if (result.rejected) {
      persist(tabs, activeId);
      return { ok: false, reason: result.rejected };
    }
    setTabs(result.tabs);
    setActiveId(result.activeId);
    persist(result.tabs, result.activeId);
    return { ok: true };
  }, [tabs, activeId, getChapterTitle, persist]);

  /** 激活页签：先 flush 当前，成功才切（D03）。返回 false 表示 flush 失败停留。 */
  const activate = useCallback(async (chapterId: string): Promise<boolean> => {
    const target = tabs.find((t) => t.chapterId === chapterId);
    if (!target) return false;
    if (target.id === activeId) return true;
    // 切走前 flush 当前激活页签；失败不切（方案 §四）
    if (activeId) {
      const flushed = await flushActive();
      if (!flushed) return false;
    }
    const nextTabs = activateTabPure(tabs, target.id);
    setTabs(nextTabs);
    setActiveId(target.id);
    persist(nextTabs, target.id);
    return true;
  }, [tabs, activeId, flushActive, persist]);

  /** 关闭页签：脏页签需调用方先确认（D06 由 UI 层确认）；关闭后回到相邻页签。 */
  const close = useCallback(async (chapterId: string): Promise<boolean> => {
    const target = tabs.find((t) => t.chapterId === chapterId);
    if (!target) return false;
    // 关闭激活页签前 flush；失败不关
    if (target.id === activeId) {
      const flushed = await flushActive();
      if (!flushed) return false;
    }
    const result = closeTabPure(tabs, activeId, target.id);
    setTabs(result.tabs);
    setActiveId(result.activeId);
    persist(result.tabs, result.activeId);
    snapshots.current.delete(target.id);
    return true;
  }, [tabs, activeId, flushActive, persist]);

  /** 关闭其他 / 右侧：调用方先逐个确认脏页签（返回待确认脏页签列表） */
  const closeOthers = useCallback(async (keepChapterId: string): Promise<boolean> => {
    if (activeId && activeId !== keepChapterId) {
      const flushed = await flushActive();
      if (!flushed) return false;
    }
    const kept = tabs.filter((t) => t.chapterId === keepChapterId);
    setTabs(kept);
    setActiveId(keepChapterId);
    persist(kept, keepChapterId);
    for (const t of tabs) if (t.chapterId !== keepChapterId) snapshots.current.delete(t.id);
    return true;
  }, [tabs, activeId, flushActive, persist]);

  const closeToRight = useCallback(async (chapterId: string): Promise<boolean> => {
    const index = tabs.findIndex((t) => t.chapterId === chapterId);
    if (index === -1) return false;
    const toClose = tabs.slice(index + 1);
    if (activeId && toClose.some((t) => t.id === activeId)) {
      const flushed = await flushActive();
      if (!flushed) return false;
    }
    const kept = tabs.slice(0, index + 1);
    setTabs(kept);
    setActiveId(activeId && kept.some((t) => t.id === activeId) ? activeId : chapterId);
    persist(kept, activeId && kept.some((t) => t.id === activeId) ? activeId : chapterId);
    for (const t of toClose) snapshots.current.delete(t.id);
    return true;
  }, [tabs, activeId, flushActive, persist]);

  /** 保存某页签视图快照（切换时由调用方从 EditorPane 读取 docJSON/selection/scrollTop 写入） */
  const saveSnapshot = useCallback((chapterId: string, snapshot: TabViewState) => {
    const prev = snapshots.current.get(chapterId);
    snapshots.current.set(chapterId, { ...snapshot, dirty: prev?.dirty ?? false });
  }, []);

  /** 读取某页签快照（切回时注入 EditorPane） */
  const getSnapshot = useCallback((chapterId: string): EditorTabSnapshot | undefined => {
    return snapshots.current.get(chapterId);
  }, []);

  /** 标记脏（T04：EditorPane onDocument 时调用，用于页签圆点提示） */
  const markDirty = useCallback((chapterId: string, dirty: boolean) => {
    const prev = snapshots.current.get(chapterId);
    snapshots.current.set(chapterId, { docJSON: prev?.docJSON, selection: prev?.selection ?? null, scrollTop: prev?.scrollTop ?? 0, dirty });
    setTabs((cur) => setDirtyPure(cur, chapterId, dirty));
  }, []);

  /** 章节重命名同步页签标题 */
  const renameTab = useCallback((chapterId: string, title: string) => {
    setTabs((cur) => setTabTitlePure(cur, chapterId, title));
  }, []);

  return {
    tabs,
    activeId,
    activeChapterId,
    initialChapterId,
    open,
    activate,
    close,
    closeOthers,
    closeToRight,
    restore,
    saveSnapshot,
    getSnapshot,
    markDirty,
    renameTab,
    MAX_TABS
  };
}
