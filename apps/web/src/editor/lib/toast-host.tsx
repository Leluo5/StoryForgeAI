import { useEffect, useState } from 'react';
import { dismissToast, subscribeToast, type ToastMessage } from './toast';
import './toast-host.css';

// ───────────────────────────── Toast 宿主（T09 接线） ─────────────────────────────
// 真源：交互细则 §3.7 添加待办反馈 + §3.13 撤销条与 Toast 互斥。
// lib/toast.ts 是订阅式纯逻辑，本组件是唯一宿主：全局只挂一处，接收命令层/状态栏消息。
// - durationMs > 0 时可撤销，文案「撤销」；= 0 常驻（失败重试），文案「重试」。
// - aria-live 播报，关闭按钮可手动消除；同一时刻只显示一条（覆盖式）。

export function ToastHost(): React.ReactElement | null {
  const [message, setMessage] = useState<ToastMessage | null>(null);

  useEffect(() => subscribeToast(setMessage), []);

  if (!message) return null;

  const actionLabel = message.durationMs === 0 ? '重试' : '撤销';

  return (
    <div className="editor-toast-host">
      <div className="editor-toast" role="status" aria-live="polite">
        <span className="editor-toast__text">{message.text}</span>
        {message.onUndo && (
          <button
            type="button"
            className="editor-toast__action"
            onClick={() => {
              // 先关闭再执行：撤销/重试期间避免旧条残留
              const action = message.onUndo;
              dismissToast();
              action?.();
            }}
          >
            {actionLabel}
          </button>
        )}
        <button type="button" className="editor-toast__close" aria-label="关闭提示" onClick={dismissToast}>
          ×
        </button>
      </div>
    </div>
  );
}

export default ToastHost;
