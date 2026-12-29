import { useEffect, useRef, useState, type CSSProperties } from 'react';
import type { CommentComposerPayload } from '../editor/types';
import { createComment } from './collab-client';
import './comment-composer.css';

// ───────────────────────────── 评论输入浮层（T09 接线） ─────────────────────────────
// 真源：交互细则 §3.7 添加评论 —— 菜单关闭后锚定快照弹出输入框；提交调用真实 createComment。
// - 锚点与 baseVersion 来自菜单打开瞬间快照（C8），提交失败保留草稿（不关闭、不清空）。
// - 浮层不抢正文焦点：textarea 自动聚焦，Esc 关闭并归还焦点给编辑器。

export interface CommentComposerProps {
  workId: string;
  chapterId: string;
  payload: CommentComposerPayload;
  onClose: () => void;
  /** 创建成功回调（宿主用于刷新评论面板） */
  onCreated?: (() => void) | undefined;
}

/** 浮层宽度（定位夹取用） */
const COMPOSER_WIDTH = 320;

export function CommentComposer({ workId, chapterId, payload, onClose, onCreated }: CommentComposerProps) {
  const [content, setContent] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const inputRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  // 锚定选区末端：右侧越界时左移，底部越界时上翻（与菜单同一套夹取思路）
  const style: CSSProperties = {
    left: Math.max(8, Math.min(payload.coords.left, (typeof window === 'undefined' ? 1024 : window.innerWidth) - COMPOSER_WIDTH - 8)),
    top: payload.coords.bottom + 8
  };

  async function submit(): Promise<void> {
    const trimmed = content.trim();
    if (!trimmed || busy) return;
    setBusy(true);
    setError('');
    try {
      await createComment(workId, chapterId, { anchor: payload.anchor, content: trimmed });
      onCreated?.();
      onClose();
    } catch (cause) {
      // 失败保留草稿（§3.7 提交失败不丢输入）
      setError(cause instanceof Error ? cause.message : '评论创建失败');
    } finally {
      setBusy(false);
    }
  }

  return (
    // eslint-disable-next-line jsx-a11y/no-noninteractive-element-interactions -- 对话框容器级 Esc/Ctrl+Enter：事件自面板内焦点元素冒泡（APG 弹窗模式）
    <div
      className="comment-composer"
      role="dialog"
      aria-label="添加评论"
      style={style}
      onKeyDown={(event) => {
        if (event.key === 'Escape') {
          event.preventDefault();
          onClose();
        }
        if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
          event.preventDefault();
          void submit();
        }
      }}
    >
      {payload.snapshot.text && (
        <blockquote className="comment-composer__quote" title="评论锚定的原文">
          {payload.snapshot.text.length > 60 ? `${payload.snapshot.text.slice(0, 60)}…` : payload.snapshot.text}
        </blockquote>
      )}
      <label htmlFor="comment-composer-input" className="comment-composer__label">新评论</label>
      <textarea
        id="comment-composer-input"
        ref={inputRef}
        rows={3}
        value={content}
        placeholder="输入评论内容（Esc 取消，Ctrl+Enter 提交）"
        onChange={(event) => setContent(event.target.value)}
      />
      {error && <p role="alert" className="comment-composer__error">{error}</p>}
      <div className="comment-composer__actions">
        <button type="button" onClick={onClose} disabled={busy}>取消</button>
        <button type="button" className="primary" onClick={() => void submit()} disabled={busy || !content.trim()}>
          {busy ? '提交中' : '提交'}
        </button>
      </div>
    </div>
  );
}

export default CommentComposer;
