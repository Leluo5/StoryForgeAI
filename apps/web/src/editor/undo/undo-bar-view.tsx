import { useCallback, useEffect, useRef, useState } from 'react';
import { Selection } from 'prosemirror-state';
import type { EditorView } from 'prosemirror-view';
import { showToast } from '../lib/toast';
import './undo-bar.css';
import {
  buildRevertSteps,
  canRevert,
  dismissUndoBar,
  pauseUndoBar,
  resumeUndoBar,
  subscribeUndoBar,
  UNDO_BAR_DURATION_MS,
  type UndoBarStateSnapshot,
  type UndoToken,
} from './undo-bar';

// ───────────────────────────── 撤销条组件（T31） ─────────────────────────────
// 真源：M-Ed-1 交互细则 §3.13 撤销条 + DoD D26 + TC-ED-MENU-10。
//
// - 3s 自动消失（§3.13）；鼠标悬停暂停计时，离开恢复。
// - 唯一性：同一时刻只显示一条（新动作替换旧条，旧 token 丢弃）。
// - 点「撤销」：构造反向事务 dispatch；文档已被改动（canRevert=false）则提示无法撤销（TC-ED-MENU-10）。
// - 与 Toast 互斥：撤销条优先，命令层显示撤销条时跳过对应 Toast。

/** 退场卸载延迟（ms）：≥ 退场动画 --duration-base 150ms，留余量避免截断末帧 */
const UNDO_BAR_EXIT_MS = 160;

export interface UndoBarProps {
  /** 编辑器视图：撤销时构造反向事务并 dispatch；未就绪时撤销按钮禁用 */
  view?: EditorView | undefined;
}

export function UndoBar({ view }: UndoBarProps): React.ReactElement | null {
  const [snapshot, setSnapshot] = useState<UndoBarStateSnapshot>({
    state: 'idle',
    token: null,
    remainingMs: UNDO_BAR_DURATION_MS,
  });

  useEffect(() => subscribeUndoBar(setSnapshot), []);

  // W4 T3 出入场对称：store 转 idle/expired 时 token 已清空，缓存上一条 token 保留 DOM 播退场；
  // 用定时器而非 animationend 卸载（jsdom 不派发动画事件），退场中再来新条则取消退场
  const visible = snapshot.state !== 'idle' && snapshot.token !== null;
  const lastTokenRef = useRef<UndoToken | null>(null);
  const [closing, setClosing] = useState(false);
  useEffect(() => {
    if (visible) {
      lastTokenRef.current = snapshot.token;
      setClosing(false);
      return;
    }
    if (lastTokenRef.current) setClosing(true);
  }, [visible, snapshot.token]);
  useEffect(() => {
    if (!closing) return undefined;
    const timer = setTimeout(() => {
      lastTokenRef.current = null;
      setClosing(false);
    }, UNDO_BAR_EXIT_MS);
    return () => clearTimeout(timer);
  }, [closing]);

  const onUndo = useCallback(() => {
    const token = snapshot.token;
    if (!token || !view) return;
    // TC-ED-MENU-10：期间文档被改动（其他写入）→ 提示无法撤销，不还原
    if (!canRevert(view.state.doc, token)) {
      dismissUndoBar();
      showToast('文档已变更，无法撤销', { durationMs: 3000 });
      return;
    }
    const steps = buildRevertSteps(token);
    if (steps.length === 0) {
      dismissUndoBar();
      showToast('文档已变更，无法撤销', { durationMs: 3000 });
      return;
    }
    const tr = view.state.tr;
    for (const step of steps) tr.step(step);
    // 反向后光标落到还原文档内的合理位置。
    // 注意：选区必须解析自事务后的 tr.doc；用 token.before.resolve 会指向旧文档，
    // dispatch 时 ProseMirror 抛 RangeError（Selection must point at the current document）。
    const target = Math.min(tr.doc.content.size, Math.max(0, view.state.selection.from));
    tr.setSelection(Selection.near(tr.doc.resolve(target)));
    view.dispatch(tr);
    dismissUndoBar();
  }, [snapshot.token, view]);

  let token: UndoToken | null = null;
  if (visible) token = snapshot.token;
  else if (closing) token = lastTokenRef.current;
  if (!token) return null;

  return (
    <div
      className={`editor-undo-bar${closing ? ' is-closing' : ''}`}
      role="status"
      aria-label="撤销提示"
      onMouseEnter={pauseUndoBar}
      onMouseLeave={resumeUndoBar}
    >
      <span className="editor-undo-bar__text">{token.label}</span>
      <button type="button" className="editor-undo-bar__btn" onClick={onUndo} disabled={!view}>
        撤销
      </button>
      <button
        type="button"
        className="editor-undo-bar__close"
        aria-label="关闭撤销提示"
        onClick={dismissUndoBar}
      >
        ×
      </button>
    </div>
  );
}

export default UndoBar;
