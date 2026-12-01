// ───────────────────────────── 工具栏折叠状态（T14） ─────────────────────────────
// 真源：M-Ed-1 交互细则 §3.10 工具栏折叠 + §4.5 工具栏 FSM + DoD D11。
//
// FSM（§4.5）：expanded ⇄ collapsed；focusModeExit 时恢复用户偏好。
//
// 两种折叠来源（关键规则）：
// 1. 用户手动折叠（非焦点）：写回偏好 `editor.toolbar.collapsed`（作者本机，§3.10 记忆）。
// 2. 焦点自动折叠：进入焦点模式 → 强制折叠，但【不写回用户偏好】；退出焦点 → 恢复用户偏好。
//    （§3.10「焦点模式下工具栏默认折叠（不写回用户偏好，退出恢复）」）
//
// 职责边界：本 hook 只管「折叠状态 + 偏好记忆」，不掺入模式状态机；
// 焦点覆盖由调用方传入 isFocus，本 hook 据此计算 effectiveCollapsed 并区分写偏好时机。

import { useCallback, useEffect, useRef, useState } from 'react';

/** 工具栏折叠偏好 localStorage 键（§3.10 记忆，作者本机，不按作品隔离） */
export const TOOLBAR_STORAGE_KEY = 'editor.toolbar.collapsed';

/** 读取持久化的折叠偏好（默认展开：false） */
function readCollapsedPref(): boolean {
  try {
    return localStorage.getItem(TOOLBAR_STORAGE_KEY) === '1';
  } catch {
    // localStorage 不可用时按默认展开（折叠是增强，非阻断）
    return false;
  }
}

/** 写回折叠偏好（仅用户手动操作调用；焦点自动折叠不调用） */
function writeCollapsedPref(collapsed: boolean): void {
  try {
    if (collapsed) localStorage.setItem(TOOLBAR_STORAGE_KEY, '1');
    else localStorage.removeItem(TOOLBAR_STORAGE_KEY);
  } catch {
    // localStorage 不可用时静默（记忆是增强，非阻断）
  }
}

export interface ToolbarCollapseOptions {
  /** 焦点模式是否开启（§3.10 焦点默认折叠不写偏好） */
  isFocus: boolean;
}

export interface ToolbarCollapse {
  /** 实际生效的折叠态（含焦点覆盖）——传给 EditorToolbar 的 collapsed */
  effectiveCollapsed: boolean;
  /** 用户偏好折叠态（不含焦点覆盖；退出焦点时恢复到此值） */
  prefCollapsed: boolean;
  /** 切换折叠：区分焦点内外的写偏好时机（§3.10 焦点内不写回偏好） */
  toggleCollapse: () => void;
  /** 进入焦点时调用：强制折叠但【不写偏好】（§3.10） */
  applyFocusCollapse: () => void;
  /** 退出焦点时调用：恢复用户偏好（§4.5 focusModeExit → 用户偏好） */
  restoreOnFocusExit: () => void;
}

/**
 * 工具栏折叠状态 hook（T14 §3.10 + §4.5）。
 * @param options.isFocus 当前是否焦点模式；进入焦点强制折叠不写偏好，退出恢复偏好。
 */
export function useToolbarCollapse(options: ToolbarCollapseOptions): ToolbarCollapse {
  const { isFocus } = options;
  // 用户偏好（持久化）；初始读取 localStorage
  const [prefCollapsed, setPrefCollapsed] = useState<boolean>(readCollapsedPref);
  // 实际生效折叠态 = 焦点自动折叠 或 用户偏好
  const [effectiveCollapsed, setEffectiveCollapsed] = useState<boolean>(prefCollapsed);
  // 镜像当前生效折叠态：避免在 setState updater 内触发副作用（严格模式双调用）
  const effectiveRef = useRef(prefCollapsed);
  // 焦点模式是否处于「自动折叠」状态（进入焦点后置 true；退出时清）
  const focusCollapsedRef = useRef(false);

  // 进入/退出焦点：强制折叠不写偏好；退出恢复用户偏好（§3.10 + §4.5）
  useEffect(() => {
    if (isFocus) {
      focusCollapsedRef.current = true;
      effectiveRef.current = true;
      setEffectiveCollapsed(true);
    } else if (focusCollapsedRef.current) {
      focusCollapsedRef.current = false;
      effectiveRef.current = prefCollapsed;
      setEffectiveCollapsed(prefCollapsed);
    }
  }, [isFocus, prefCollapsed]);

  // 用户手动切换：焦点内只改生效态，不写偏好；焦点外写偏好（§3.10 记忆）
  const toggleCollapse = useCallback((): void => {
    const next = !effectiveRef.current;
    effectiveRef.current = next;
    if (isFocus) {
      // 焦点内：手动切换仍不写回偏好（§3.10）；仅影响本次焦点会话的显示
      setEffectiveCollapsed(next);
      return;
    }
    // 焦点外：写回用户偏好（§3.10 记忆 editor.toolbar.collapsed）
    setPrefCollapsed(next);
    writeCollapsedPref(next);
    setEffectiveCollapsed(next);
  }, [isFocus]);

  // 供外部（进入焦点动作）显式调用；幂等
  const applyFocusCollapse = useCallback((): void => {
    focusCollapsedRef.current = true;
    effectiveRef.current = true;
    setEffectiveCollapsed(true);
  }, []);

  // 供外部（退出焦点动作）显式调用；幂等
  const restoreOnFocusExit = useCallback((): void => {
    focusCollapsedRef.current = false;
    effectiveRef.current = prefCollapsed;
    setEffectiveCollapsed(prefCollapsed);
  }, [prefCollapsed]);

  return {
    effectiveCollapsed,
    prefCollapsed,
    toggleCollapse,
    applyFocusCollapse,
    restoreOnFocusExit,
  };
}
