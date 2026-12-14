// ============================================================================
// M-Ed-5 T01 · 多页签编辑状态模型（纯函数，无 IO / 无 React 依赖）
// 依据：docs/04-功能交付档案/M-Ed-5-多页签编辑/02-技术方案.md §四 §六 §七
//       docs/04-功能交付档案/M-Ed-5-多页签编辑/01-需求澄清.md（D01–D10）
//
// 职责：
//   - 页签集合：打开/关闭/激活/脏标记（reducer 动作 → 状态迁移）
//   - 上限：MAX_TABS=8，超限拒开并返回拒绝原因（D01）
//   - 淘汰策略：上限已满时按「最久未活跃」淘汰最老页签（D01）
//   - 恢复策略：sessionStorage['editor.tabs'] 持久化 + 截断到上限（D07）
//   - 关闭脏页签前需确认（D05/D06 由组件层弹确认，此处只暴露脏集合）
//
// 生命周期：会话内有效；持久化键由 T05 组件层负责（本文件不碰 storage）。
// 纯函数便于单测穷举迁移表；依赖仅 @storyforge/contracts 类型。
// ============================================================================

import type { EditorTabState } from '@storyforge/contracts';

/** 页签上限（技术方案 §四：最多同时 8 个） */
export const MAX_TABS = 8;
/** 关闭页签前脏确认文案（D05/D06） */
export const DIRTY_CONFIRM_TEXT = '该章节有未保存的修改，关闭前请先保存或放弃更改？';

/** 页签拒绝原因（D01 上限拒绝） */
export type TabRejectReason = 'limit_reached';

export interface EditorTabAction {
  type: 'open' | 'close' | 'activate' | 'set-dirty' | 'set-title' | 'reset';
  /** open/activate/set-dirty/set-title 目标页签 id（close 也用它定位） */
  id?: string;
  /** open：章节元数据 */
  chapterId?: string;
  title?: string;
  /** set-dirty：脏标记 */
  dirty?: boolean;
}

export interface OpenTabResult {
  tabs: EditorTabState[];
  activeId: string | null;
  /** 上限拒绝时返回原因，打开成功的页签不返回 */
  rejected?: TabRejectReason;
}

/** 打开页签：已存在则激活；未满则追加；已满且不存在则拒开（D01） */
export function openTab(
  tabs: EditorTabState[],
  activeId: string | null,
  chapterId: string,
  title: string
): OpenTabResult {
  const existing = tabs.find((t) => t.chapterId === chapterId);
  if (existing) {
    return { tabs, activeId: existing.id };
  }
  if (tabs.length >= MAX_TABS) {
    return { tabs, activeId, rejected: 'limit_reached' };
  }
  const now = Date.now();
  const tab: EditorTabState = {
    id: `${chapterId}`,
    chapterId,
    title,
    lastActiveAt: now,
    dirty: false
  };
  return { tabs: [...tabs, tab], activeId: tab.id };
}

/** 关闭页签：返回新集合与新激活页签（关闭激活页签时激活相邻右侧页签） */
export function closeTab(
  tabs: EditorTabState[],
  activeId: string | null,
  targetId: string
): { tabs: EditorTabState[]; activeId: string | null } {
  const index = tabs.findIndex((t) => t.id === targetId);
  if (index === -1) {
    return { tabs, activeId };
  }
  const next = tabs.filter((t) => t.id !== targetId);
  if (activeId !== targetId) {
    return { tabs: next, activeId };
  }
  // 关闭激活页签：优先激活右侧相邻，否则左侧相邻，否则 null
  const neighbor = next[index] ?? next[index - 1] ?? null;
  return { tabs: next, activeId: neighbor?.id ?? null };
}

/** 激活页签（更新 lastActiveAt，保持原顺序） */
export function activateTab(
  tabs: EditorTabState[],
  targetId: string
): EditorTabState[] {
  const now = Date.now();
  return tabs.map((t) => (t.id === targetId ? { ...t, lastActiveAt: now } : t));
}

/** 设置脏标记（T04 flush 成功后由组件层清脏） */
export function setDirty(
  tabs: EditorTabState[],
  targetId: string,
  dirty: boolean
): EditorTabState[] {
  return tabs.map((t) => (t.id === targetId ? { ...t, dirty } : t));
}

/** 更新页签标题（章节重命名时同步） */
export function setTabTitle(
  tabs: EditorTabState[],
  targetId: string,
  title: string
): EditorTabState[] {
  return tabs.map((t) => (t.id === targetId ? { ...t, title } : t));
}

/** 恢复页签：从持久化快照重建（D01/D07）
 *  1) 按 chapterId 去重（保留首个出现）
 *  2) 超过上限：保留 lastActiveAt 最大的 MAX_TABS 个，仍按原打开顺序排列
 *  3) 激活最近活跃（lastActiveAt 最大）的页签 */
export function restoreTabs(raw: unknown): { tabs: EditorTabState[]; activeId: string | null } {
  if (!Array.isArray(raw)) {
    return { tabs: [], activeId: null };
  }
  const valid = raw.filter(
    (t): t is EditorTabState =>
      typeof t === 'object' &&
      t !== null &&
      typeof (t as EditorTabState).id === 'string' &&
      typeof (t as EditorTabState).chapterId === 'string' &&
      typeof (t as EditorTabState).title === 'string'
  );
  const seen = new Set<string>();
  const deduped = valid.filter((t) => {
    if (seen.has(t.chapterId)) return false;
    seen.add(t.chapterId);
    return true;
  });
  let kept = deduped;
  if (deduped.length > MAX_TABS) {
    const topSet = new Set(
      [...deduped]
        .sort((a, b) => b.lastActiveAt - a.lastActiveAt)
        .slice(0, MAX_TABS)
        .map((t) => t.chapterId)
    );
    kept = deduped.filter((t) => topSet.has(t.chapterId));
  }
  let newestId: string | null = null;
  let newestAt = -Infinity;
  for (const t of kept) {
    if (t.lastActiveAt > newestAt) {
      newestAt = t.lastActiveAt;
      newestId = t.id;
    }
  }
  return { tabs: kept, activeId: newestId };
}

/** 当前是否脏（存在任一 dirty 页签，D05/D06） */
export function hasDirty(tabs: EditorTabState[]): boolean {
  return tabs.some((t) => t.dirty);
}

/** 关闭「其他」：保留指定页签，其余全部关闭（需先逐个确认脏，由组件层执行） */
export function closeOthers(
  tabs: EditorTabState[],
  keepId: string
): { tabs: EditorTabState[]; closed: EditorTabState[] } {
  const closed = tabs.filter((t) => t.id !== keepId);
  const kept = tabs.filter((t) => t.id === keepId);
  return { tabs: kept, closed };
}

/** 关闭「右侧」：保留 index 及之前的页签 */
export function closeToRight(
  tabs: EditorTabState[],
  keepId: string
): { tabs: EditorTabState[]; closed: EditorTabState[] } {
  const index = tabs.findIndex((t) => t.id === keepId);
  if (index === -1) return { tabs, closed: [] };
  const closed = tabs.slice(index + 1);
  return { tabs: tabs.slice(0, index + 1), closed };
}
