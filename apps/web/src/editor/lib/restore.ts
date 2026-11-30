// ───────────────────────────── 恢复意图（T04） ─────────────────────────────
// 真源：M-Ed-1 交互细则 §3.9 焦点模式——记录恢复意图 {left, right}（是否展开），
// 退出时恢复；若期间用户手动开过侧栏，以用户最新操作为准。

export interface RestoreIntent {
  left: boolean;
  right: boolean;
}

export interface SidebarState {
  left: boolean;
  right: boolean;
}

/**
 * 合并恢复意图与用户手动变更（§3.9：手动修改优先）。
 * @param intent 进入焦点模式时记录的展开状态
 * @param manual 退出时用户当前实际展开状态（手动开过则为 true）
 * @returns 应恢复的侧栏状态
 */
export function resolveRestoreIntent(intent: RestoreIntent, manual: SidebarState | null): SidebarState {
  if (!manual) return { left: intent.left, right: intent.right };
  return { left: manual.left, right: manual.right };
}

/** 记录进入焦点模式时的意图 */
export function captureRestoreIntent(current: SidebarState): RestoreIntent {
  return { left: current.left, right: current.right };
}

/** 焦点模式下侧栏是否被折叠为条带（§3.9：收起为 48px 条带，非 display:none） */
export function isSidebarCollapsed(expanded: boolean): boolean {
  return !expanded;
}
