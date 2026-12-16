// ───────────────────────────── 轻量 Toast（T09） ─────────────────────────────
// §3.7 添加待办：成功「已添加待办」+ 可撤销 3s；失败提示 + 重试。
// 实现为订阅式纯函数：ToastHost 组件（宿主接入）订阅消息流，命令层只调 showToast。
// 不 import React，保证可单测（与命令层解耦）。
import { getRuntimeFeatureNumber } from '../../settings/runtime';

export interface ToastMessage {
  id: number;
  text: string;
  /** 可撤销时长 ms；0 表示常驻（失败重试场景，需用户主动关闭/操作） */
  durationMs: number;
  onUndo?: (() => void) | undefined;
}

type Listener = (message: ToastMessage | null) => void;

const listeners = new Set<Listener>();
let current: ToastMessage | null = null;
let seq = 0;

/** 订阅 Toast 消息流（宿主用）；返回取消订阅函数 */
export function subscribeToast(listener: Listener): () => void {
  listeners.add(listener);
  listener(current);
  return () => { listeners.delete(listener); };
}

function emit(): void {
  for (const listener of listeners) listener(current);
}

/** 关闭当前 Toast（宿主关闭按钮 / 撤销后调用） */
export function dismissToast(): void {
  current = null;
  emit();
}

/** 显示 Toast；durationMs 缺省取设置面板的 interface.toast_duration_ms，0 表示常驻（不自动消失） */
export function showToast(text: string, options: { durationMs?: number; onUndo?: () => void } = {}): void {
  const { durationMs = getRuntimeFeatureNumber('interface.toast_duration_ms', 2200), onUndo } = options;
  // 新消息替换旧消息（§3.13 唯一性：同一时刻只显示一条）
  current = { id: ++seq, text, durationMs, onUndo };
  emit();
  if (durationMs > 0) {
    setTimeout(() => {
      if (current?.id === seq) dismissToast();
    }, durationMs);
  }
}
