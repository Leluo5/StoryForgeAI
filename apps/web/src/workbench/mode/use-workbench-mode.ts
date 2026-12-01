// ───────────────────────────── 工作台模式状态机（T11/T12） ─────────────────────────────
// 真源：M-Ed-1 交互细则 §3.9 焦点模式 + §4.3 工作台模式 FSM + DoD D08/D09。
//
// FSM（§4.3）：standard → focus → typewriter 三态，typewriter 是 focus 的子态。
// - standard → focus：Ctrl+\；记录恢复意图，加 is-focus。
// - focus → typewriter：Ctrl+Shift+\；加 is-typewriter，启用行位跟随。
// - typewriter → focus：Esc 或 Ctrl+Shift+\；移除行位跟随，保留限宽。
// - focus/typewriter → standard：Esc（无浮层）或 Ctrl+\；按恢复意图还原侧栏。
//
// 职责边界（决策 7）：
// - 本 hook 只管「模式状态机 + 恢复意图」，不改 --left-width / --right-width（让路规则由布局避让定义）。
// - 根节点 class 由调用方（workbench-page）依据 isFocus/isTypewriter 挂载 `is-focus`/`is-typewriter`。
// - 侧栏条带化（48px）与正文限宽居中是纯 CSS（.workbench.is-focus），本 hook 不操作 DOM。
// - 打字机行位跟随由 editor/plugins/typewriter.ts 承担（插件层），本 hook 只暴露 isTypewriter 状态。
//
// 关键规则：
// 1. 进入：捕获恢复意图（captureRestoreIntent），置 isFocus = true。
// 2. 退出：isFocus = false；侧栏按恢复意图还原（resolveRestoreIntent，手动开过以最新为准）。
// 3. Esc 链：无浮层时才退出焦点模式（resolveEscTarget 的 exitFocusMode）。
// 4. 冲突自动退出：saveState 进入 conflict / recovering 时自动退出（§3.9 冲突行）。
// 5. 记忆 editor.mode：localStorage 持久化，但冷启动默认标准（不自动进焦点）。
// 6. 侧栏展开状态变更记录为 manual（退出时优先）。

import { useCallback, useEffect, useRef, useState } from 'react';
import {
  captureRestoreIntent,
  resolveRestoreIntent,
  type RestoreIntent,
  type SidebarState,
} from '../../editor/lib/restore';
import { resolveEscTarget, type EscLayer } from '../../editor/lib/esc';

/**
 * 冷启动默认标准模式（§3.9）：记忆 editor.mode 仅用于「偏好记录」，
 * 但冷启动不自动进焦点——初始 isFocus 恒为 false，刷新后回到标准。
 * 记忆值保留在 localStorage 供下次会话参考，不参与初始状态计算。
 */
const MODE_STORAGE_KEY = 'editor.mode';
/** 冲突/恢复中视为「先解决冲突」，自动退出焦点模式（§3.9 冲突行） */
const CONFLICT_SAVE_STATES = new Set(['conflict', 'recovering']);

export interface WorkbenchModeOptions {
  /** 当前保存状态（writer.status）；conflict / recovering 触发自动退出 */
  saveState?: string;
  /** 左侧栏是否展开 */
  leftExpanded: boolean;
  /** 右侧栏是否展开 */
  rightExpanded: boolean;
  /** 已打开的 Esc 层（通常空数组）；无浮层时才允许退出焦点模式 */
  escStack?: readonly EscLayer[];
}

export interface WorkbenchMode {
  /** 焦点模式是否开启（挂到根节点 is-focus class） */
  isFocus: boolean;
  /** 打字机模式是否开启（叠加 is-typewriter class；仅当 isFocus 时可为 true） */
  isTypewriter: boolean;
  /** 进入焦点模式（捕获恢复意图） */
  enterFocus: () => void;
  /** 退出焦点模式（恢复意图还原侧栏；同时退出打字机） */
  exitFocus: () => void;
  /** 切换焦点模式 */
  toggleFocus: () => void;
  /** 进入打字机模式（须先进入焦点模式；未在焦点则自动先 enterFocus） */
  enterTypewriter: () => void;
  /** 退出打字机模式，回到焦点模式（保留限宽） */
  exitTypewriter: () => void;
  /** 切换打字机模式（进入时确保在焦点模式） */
  toggleTypewriter: () => void;
}

/** 冷启动初始状态：标准模式（§3.9 冷启动默认标准，不自动进焦点） */
function readInitialFocus(): boolean {
  return false;
}

/**
 * 焦点模式状态机（T11）。
 * 调用方负责：根节点 class（isFocus → `is-focus`）、退出时应用 resolveRestoreIntent 结果到侧栏。
 */
export function useWorkbenchMode(options: WorkbenchModeOptions): WorkbenchMode {
  const { saveState, leftExpanded, rightExpanded, escStack } = options;
  const [isFocus, setIsFocus] = useState<boolean>(readInitialFocus);
  // 打字机模式是焦点模式的子态：仅当 isFocus 时可为 true（§4.3 FSM 三态）
  const [isTypewriter, setIsTypewriter] = useState<boolean>(false);
  // 进入时捕获的恢复意图；退出时用它 + 手动变更还原侧栏
  const intentRef = useRef<RestoreIntent | null>(null);
  // 焦点模式下用户是否手动改过侧栏（§3.9 手动开过以最新为准）
  const manualRef = useRef<SidebarState | null>(null);

  const enterFocus = useCallback((): void => {
    intentRef.current = captureRestoreIntent({ left: leftExpanded, right: rightExpanded });
    manualRef.current = null;
    setIsFocus(true);
    try {
      localStorage.setItem(MODE_STORAGE_KEY, 'focus');
    } catch {
      // localStorage 不可用时静默（记忆是增强，非阻断）
    }
  }, [leftExpanded, rightExpanded]);

  const exitFocus = useCallback((): void => {
    intentRef.current = null;
    manualRef.current = null;
    setIsFocus(false);
    // 退出焦点模式必退出打字机（§4.3：typewriter 是 focus 的子态）
    setIsTypewriter(false);
    try {
      localStorage.setItem(MODE_STORAGE_KEY, 'standard');
    } catch {
      // 同上
    }
  }, []);

  const toggleFocus = useCallback((): void => {
    if (isFocus) exitFocus();
    else enterFocus();
  }, [isFocus, enterFocus, exitFocus]);

  const enterTypewriter = useCallback((): void => {
    // §4.3：typewriter 仅在 focus 态可达；未在焦点先自动进入焦点
    if (!isFocus) enterFocus();
    setIsTypewriter(true);
  }, [isFocus, enterFocus]);

  const exitTypewriter = useCallback((): void => {
    // 移除行位跟随，保留限宽（§4.3：typewriter → focus）
    setIsTypewriter(false);
  }, []);

  const toggleTypewriter = useCallback((): void => {
    if (isTypewriter) exitTypewriter();
    else enterTypewriter();
  }, [isTypewriter, enterTypewriter, exitTypewriter]);

  // 侧栏展开状态在焦点模式下变化视为用户手动变更（§3.9 手动开过以最新为准）
  useEffect(() => {
    if (isFocus) {
      manualRef.current = { left: leftExpanded, right: rightExpanded };
    }
  }, [isFocus, leftExpanded, rightExpanded]);

  // 冲突自动退出（§3.9 冲突行）：saveState 进入 conflict / recovering 时强制退出焦点模式
  useEffect(() => {
    if (isFocus && saveState && CONFLICT_SAVE_STATES.has(saveState)) {
      exitFocus();
    }
  }, [isFocus, saveState, exitFocus]);

  // Esc 链：无浮层时才退出（§3.6 优先级链）。
  // 打字机态是焦点子态：Esc 先退打字机（typewriter → focus），再退焦点（focus → standard）。
  useEffect(() => {
    if (!isFocus) return undefined;
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return;
      // §3.6 Esc 优先级链：菜单/浮层打开时 Esc 先归浮层（其 keydown 会冒泡到 window），
      // 焦点模式是最后一道，不能在浮层还在时抢先退出。
      if (typeof document !== 'undefined' && document.querySelector('[role="menu"], [role="dialog"]')) return;
      const resolution = resolveEscTarget(escStack ?? [], isFocus);
      if (resolution.exitFocusMode) {
        event.preventDefault();
        if (isTypewriter) exitTypewriter();
        else exitFocus();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isFocus, isTypewriter, escStack, exitTypewriter, exitFocus]);

  return {
    isFocus,
    isTypewriter,
    enterFocus,
    exitFocus,
    toggleFocus,
    enterTypewriter,
    exitTypewriter,
    toggleTypewriter,
  };
}

/** 退出时计算应恢复的侧栏状态（§3.9：恢复意图优先，手动变更覆盖） */
export function resolveSidebarOnExit(intent: RestoreIntent | null, manual: SidebarState | null): SidebarState {
  return resolveRestoreIntent(intent ?? { left: false, right: false }, manual);
}
