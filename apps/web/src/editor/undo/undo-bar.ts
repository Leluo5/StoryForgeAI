// ───────────────────────────── 撤销条纯逻辑（T31） ─────────────────────────────
// 真源：M-Ed-1 交互细则 §3.13 撤销条 + DoD D26 + TC-ED-MENU-10。
//
// 职责边界：
// - 本文件只含撤销条的**纯状态逻辑**（计时、唯一性、悬停暂停、跨文档判定），不 import React。
// - 反向事务由 UndoToken 携带的 steps 在 UndoBar 组件中应用（见 undo-bar.tsx）。
// - UndoToken 由写类命令（edit.bold / italic / clearFormat / cut / paste）在执行事务后构造。
//   AI 接受走版本回滚，不产生撤销条（D26 排除项）。

import type { Node } from 'prosemirror-model';
import type { Step } from 'prosemirror-transform';
import { dismissToast } from '../lib/toast';

// ───────────────────────────── UndoToken ─────────────────────────────

/**
 * 撤销令牌：写类命令执行成功后返回，供撤销条在 3s 内还原。
 * - steps：已应用事务的步骤（正向 invert 后逆序还原到 before）。
 * - before：应用前文档（还原目标）。
 * - after：应用后文档（撤销条显示瞬间的文档快照；用于判定期间是否被再次改动）。
 * - label：撤销动作标签（如「撤销加粗」）。
 */
export interface UndoToken {
  /** 撤销动作标签（展示在撤销条，如「撤销加粗」） */
  label: string;
  /** 应用前文档（还原目标） */
  before: Node;
  /** 应用后文档（撤销条显示瞬间的文档快照） */
  after: Node;
  /** 已应用步骤（撤销时正向 invert 后逆序还原） */
  steps: readonly Step[];
}

/** 撤销条可见时长（ms）：3 秒后自动消失（§3.13） */
export const UNDO_BAR_DURATION_MS = 3000;

/** 撤销条状态机状态（唯一性：同一时刻只显示一条，§3.13） */
export type UndoBarState = 'idle' | 'visible' | 'paused' | 'expired';

/** 撤销条状态快照（订阅式，供组件渲染） */
export interface UndoBarStateSnapshot {
  state: UndoBarState;
  token: UndoToken | null;
  /** 剩余毫秒（悬停暂停时用于恢复计时）；组件层据此渲染进度 */
  remainingMs: number;
}

/** 撤销条订阅监听 */
type Listener = (snapshot: UndoBarStateSnapshot) => void;

// ───────────────────────────── 纯函数：跨文档判定 ─────────────────────────────

/**
 * 撤销是否仍有效：仅当当前文档与 token.after（撤销条显示瞬间快照）逐节点相等时才可还原。
 * - 期间文档被改动（其他写入）→ eq=false → 不可撤销（TC-ED-MENU-10「期间文档被改动则提示无法撤销」）。
 */
export function canRevert(currentDoc: Node, token: UndoToken): boolean {
  return currentDoc.eq(token.after);
}

/**
 * 构造反向事务步骤序列（撤销执行体）。
 * - 正向遍历 token.steps，在每个 step 应用前文档上 invert（ProseMirror Step.invert(doc) 约定）。
 * - 逆序返回，供调用方按顺序 append 到 view.state.tr 并 dispatch。
 * - 任一步 apply 失败（返回 null doc）→ 返回空数组（调用方视为不可撤销）。
 */
export function buildRevertSteps(token: UndoToken): readonly Step[] {
  const inverses: Step[] = [];
  let doc: Node = token.before;
  for (const step of token.steps) {
    inverses.push(step.invert(doc));
    const applied = step.apply(doc);
    if (!applied.doc) return [];
    doc = applied.doc;
  }
  return inverses.reverse();
}

// ───────────────────────────── 订阅式撤销条状态机 ─────────────────────────────
// 实现为模块级单例（与 toast.ts 同风格）：UndoBarHost 组件订阅，命令层只调 showUndoBar。

let state: UndoBarState = 'idle';
let currentToken: UndoToken | null = null;
let remainingMs = UNDO_BAR_DURATION_MS;
let durationMs = UNDO_BAR_DURATION_MS;
let timer: ReturnType<typeof setTimeout> | null = null;
let startedAt = 0;
const listeners = new Set<Listener>();

function emit(): void {
  const snapshot: UndoBarStateSnapshot = { state, token: currentToken, remainingMs };
  for (const listener of listeners) listener(snapshot);
}

function clearTimer(): void {
  if (timer) {
    clearTimeout(timer);
    timer = null;
  }
}

/** 结算剩余毫秒（暂停期间调用；避免恢复时跳秒） */
function settleRemaining(): void {
  if (startedAt > 0) {
    const elapsed = Date.now() - startedAt;
    remainingMs = Math.max(0, durationMs - elapsed);
  }
}

/** 启动到期计时（默认 3s；替换全部等场景可用更长时长） */
function startTimer(): void {
  clearTimer();
  startedAt = Date.now();
  timer = setTimeout(() => {
    state = 'expired';
    currentToken = null;
    remainingMs = 0;
    emit();
  }, remainingMs);
}

/** 订阅撤销条状态（宿主用）；返回取消订阅函数 */
export function subscribeUndoBar(listener: Listener): () => void {
  listeners.add(listener);
  listener({ state, token: currentToken, remainingMs });
  return () => { listeners.delete(listener); };
}

/** 关闭当前撤销条（撤销执行后 / 用户手动关闭 / 过期） */
export function dismissUndoBar(): void {
  clearTimer();
  state = 'idle';
  currentToken = null;
  remainingMs = UNDO_BAR_DURATION_MS;
  durationMs = UNDO_BAR_DURATION_MS;
  emit();
}

/**
 * 显示撤销条（§3.13）：
 * - 唯一性：同一时刻只显示一条，新 token 替换旧 token 并丢弃（§3.13「新动作替换旧条」）。
 * - 与 Toast 冲突：撤销条优先（由调用方在显示撤销条时跳过对应 Toast）。
 * @param durationMs 展示时长；默认 3s，替换全部按 5b 方案使用 5s。
 */
export function showUndoBar(token: UndoToken, duration = UNDO_BAR_DURATION_MS): void {
  clearTimer();
  // 与 Toast 互斥：撤销条优先（§3.13），清理现有 Toast
  dismissToast();
  currentToken = token;
  state = 'visible';
  durationMs = duration;
  remainingMs = duration;
  emit();
  startTimer();
}

/** 鼠标悬停：暂停计时（§3.13「鼠标悬停时暂停计时」） */
export function pauseUndoBar(): void {
  if (state !== 'visible') return;
  settleRemaining();
  clearTimer();
  state = 'paused';
  emit();
}

/** 鼠标离开：恢复计时（从暂停时剩余时长继续） */
export function resumeUndoBar(): void {
  if (state !== 'paused') return;
  state = 'visible';
  emit();
  startTimer();
}

/** 供测试复位（模块级单例状态不跨用例泄漏） */
export function resetUndoBarForTest(): void {
  clearTimer();
  state = 'idle';
  currentToken = null;
  remainingMs = UNDO_BAR_DURATION_MS;
  durationMs = UNDO_BAR_DURATION_MS;
  startedAt = 0;
  listeners.clear();
}
