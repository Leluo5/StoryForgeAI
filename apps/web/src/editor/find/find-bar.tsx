import { useCallback, useEffect, useRef, useState } from 'react';
import { TextSelection } from 'prosemirror-state';
import type { EditorView } from 'prosemirror-view';
import {
  collectFindMatches,
  DEFAULT_FIND_OPTIONS,
  FIND_DEBOUNCE_MS,
  FindPatternError,
  hasCjk,
  type FindMatch,
  type FindOptions
} from './find-model';
import { replaceAll, replaceCurrent } from './find-replace';
import './find.css';
import './find-bar.css';

// ───────────────────────────── W1 · 5b 章内查找替换条 ─────────────────────────────
// 真源：产品方案 §5.2–§5.7。
// - 查找条位于正文上方、章信息条之下，占位不覆盖正文；
// - 输入 150ms 防抖；Enter / Shift+Enter 前后跳转；首尾循环时轻提示；
// - 焦点留在查找输入框，正文只做视觉高亮；Esc 关闭后焦点回到当前命中；
// - 替换全部二次确认，一次事务 + 5 秒撤销条。

export interface FindBarSnapshot {
  matches: FindMatch[];
  activeIndex: number;
  total: number;
  truncated: boolean;
  error: string;
}

const EMPTY_SNAPSHOT: FindBarSnapshot = {
  matches: [],
  activeIndex: 0,
  total: 0,
  truncated: false,
  error: ''
};

export interface FindBarProps {
  open: boolean;
  replaceOpen: boolean;
  view: EditorView | undefined;
  /** 正文版本号：正文变化后自动重查（§5.4 / §5.6） */
  docVersion: number;
  initialQuery?: string;
  initialReplacement?: string;
  /** 递增时重新聚焦查找输入框（Ctrl/Cmd+F 重复按下） */
  focusNonce?: number;
  /** 替换禁用原因：只读 / 冲突 / 恢复中 / AI 预览或任务中（D6） */
  replaceDisabledReason?: string | undefined;
  onClose(): void;
  onReplaceOpenChange(open: boolean): void;
  onSnapshot(snapshot: FindBarSnapshot): void;
  onQueryChange?(query: string, replacement: string): void;
  onNotify?(message: string): void;
  /** W4 6g：全书替换入口（仅开关开启时传入；W1–W3 不显示） */
  onOpenWorkReplace?: (() => void) | undefined;
}

function scrollMatchIntoView(view: EditorView, match: FindMatch): void {
  try {
    const coords = view.coordsAtPos(match.from);
    let scroller: HTMLElement | null = view.dom as HTMLElement;
    while (scroller && scroller.scrollHeight <= scroller.clientHeight) {
      scroller = scroller.parentElement;
    }
    const target = scroller ?? view.dom;
    const rect = target.getBoundingClientRect();
    const relative = coords.top - rect.top;
    target.scrollTop += relative - target.clientHeight / 2;
  } catch {
    // jsdom / 布局异常时忽略滚动，不影响查找
  }
}

export function FindBar(props: FindBarProps) {
  const {
    open, replaceOpen, view, docVersion, initialQuery = '', initialReplacement = '',
    focusNonce = 0, replaceDisabledReason, onClose, onReplaceOpenChange, onSnapshot, onQueryChange, onNotify, onOpenWorkReplace
  } = props;
  const [query, setQuery] = useState(initialQuery);
  const [replacement, setReplacement] = useState(initialReplacement);
  const [options, setOptions] = useState<FindOptions>(DEFAULT_FIND_OPTIONS);
  const [optionsOpen, setOptionsOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(0);
  const [result, setResult] = useState(EMPTY_SNAPSHOT);
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState('');
  const inputRef = useRef<HTMLInputElement>(null);
  const snapshotRef = useRef(onSnapshot);
  snapshotRef.current = onSnapshot;

  // 打开时聚焦输入框；关闭时清空错误与确认框
  useEffect(() => {
    if (!open) {
      setConfirming(false);
      setError('');
      return;
    }
    setQuery(initialQuery);
    setReplacement(initialReplacement);
    setActiveIndex(0);
    const frame = requestAnimationFrame(() => inputRef.current?.focus());
    return () => cancelAnimationFrame(frame);
  }, [open, initialQuery, initialReplacement]);

  useEffect(() => {
    if (!open) return;
    const frame = requestAnimationFrame(() => inputRef.current?.focus());
    return () => cancelAnimationFrame(frame);
  }, [open, focusNonce]);

  // 查找：150ms 防抖 + 正文版本变化自动重查
  useEffect(() => {
    if (!open || !view) {
      setResult(EMPTY_SNAPSHOT);
      snapshotRef.current(EMPTY_SNAPSHOT);
      return;
    }
    const timer = setTimeout(() => {
      if (query.length === 0) {
        setResult(EMPTY_SNAPSHOT);
        snapshotRef.current(EMPTY_SNAPSHOT);
        setError('');
        return;
      }
      try {
        const found = collectFindMatches(view.state.doc, query, options);
        const nextIndex = found.matches.length === 0 ? 0 : Math.min(activeIndex, found.matches.length - 1);
        const snapshot: FindBarSnapshot = {
          matches: found.matches,
          activeIndex: nextIndex,
          total: found.total,
          truncated: found.truncated,
          error: ''
        };
        setResult(snapshot);
        snapshotRef.current(snapshot);
        setError('');
        setActiveIndex(nextIndex);
        const active = found.matches[nextIndex];
        if (active) scrollMatchIntoView(view, active);
      } catch (cause) {
        const message = cause instanceof FindPatternError ? cause.message : '查找失败';
        setResult(EMPTY_SNAPSHOT);
        snapshotRef.current({ ...EMPTY_SNAPSHOT, error: message });
        setError(message);
      }
    }, FIND_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [open, view, query, options, docVersion, activeIndex]);

  useEffect(() => {
    onQueryChange?.(query, replacement);
  }, [query, replacement, onQueryChange]);

  const matches = result.matches;
  const total = result.total;
  const truncated = result.truncated;
  const countLabel = query.length === 0 ? '0/0' : `${matches.length === 0 ? 0 : activeIndex + 1}/${truncated ? '1000+' : total}`;
  const wholeWordDisabled = hasCjk(query);

  const move = useCallback((delta: number): void => {
    if (!view || matches.length === 0) return;
    const raw = activeIndex + delta;
    let next = raw;
    let wrapped = '';
    if (raw < 0) {
      next = matches.length - 1;
      wrapped = '已回到最后一处';
    } else if (raw >= matches.length) {
      next = 0;
      wrapped = '已回到第一处';
    }
    setActiveIndex(next);
    const match = matches[next];
    if (match) scrollMatchIntoView(view, match);
    if (wrapped) onNotify?.(wrapped);
  }, [view, matches, activeIndex, onNotify]);

  // F3 / Shift+F3：查找条打开时全局可用（§3.5）
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'F3') return;
      event.preventDefault();
      move(event.shiftKey ? -1 : 1);
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [open, move]);

  const close = useCallback((): void => {
    // Esc 关闭后焦点回到当前命中处（§3.5 / §5.4）
    const match = matches[activeIndex];
    if (view && match) {
      try {
        view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, match.from, match.to)));
        view.focus();
      } catch {
        // 位置失效时只关闭，不打断编辑
      }
    }
    onClose();
  }, [view, matches, activeIndex, onClose]);

  function runReplaceCurrent(): void {
    if (!view || replaceDisabledReason) return;
    const outcome = replaceCurrent(view, { query, options, replacement }, activeIndex);
    if (!outcome.ok) {
      onNotify?.(outcome.message ?? '替换失败');
      return;
    }
    onNotify?.('已替换 1 处');
    setActiveIndex(outcome.nextIndex);
  }

  function confirmReplaceAll(): void {
    setConfirming(false);
    if (!view || replaceDisabledReason) return;
    const outcome = replaceAll(view, { query, options, replacement });
    if (!outcome.ok) {
      onNotify?.(outcome.message ?? '替换失败');
      return;
    }
    onNotify?.(`已替换 ${outcome.replaced} 处`);
  }

  if (!open) return null;

  return (
    <div className="editor-find-bar" role="search" aria-label="章内查找替换">
      <div className="editor-find-bar__row">
        <label className="editor-find-bar__field">
          <span className="editor-find-bar__label">查找</span>
          <input
            ref={inputRef}
            type="text"
            value={query}
            placeholder="在当前章查找"
            aria-label="查找内容"
            onChange={(event) => { setQuery(event.target.value); setActiveIndex(0); }}
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                event.preventDefault();
                move(event.shiftKey ? -1 : 1);
              } else if (event.key === 'Escape') {
                event.preventDefault();
                close();
              }
            }}
          />
        </label>
        <span className="editor-find-bar__count" aria-live="polite" aria-label={`命中 ${countLabel}`}>{countLabel}</span>
        <button type="button" aria-label="上一个命中" title="上一个（Shift+Enter / Shift+F3）" onClick={() => move(-1)} disabled={matches.length === 0}>↑</button>
        <button type="button" aria-label="下一个命中" title="下一个（Enter / F3）" onClick={() => move(1)} disabled={matches.length === 0}>↓</button>
        <button type="button" aria-expanded={optionsOpen} onClick={() => setOptionsOpen((open) => !open)}>选项</button>
        <button type="button" aria-pressed={replaceOpen} aria-label="展开替换行" onClick={() => onReplaceOpenChange(!replaceOpen)}>替换</button>
        <button type="button" aria-label="关闭查找" title="关闭（Esc）" onClick={close}>✕</button>
      </div>

      {replaceOpen ? (
        <div className="editor-find-bar__row">
          <label className="editor-find-bar__field">
            <span className="editor-find-bar__label">替换</span>
            <input
              type="text"
              value={replacement}
              placeholder="替换为"
              aria-label="替换内容"
              onChange={(event) => setReplacement(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Escape') {
                  event.preventDefault();
                  close();
                }
              }}
            />
          </label>
          <button type="button" onClick={runReplaceCurrent} aria-label="替换当前"
            disabled={Boolean(replaceDisabledReason) || matches.length === 0}
            title={replaceDisabledReason ?? '替换当前命中'}>
            替换
          </button>
          <button type="button" onClick={() => setConfirming(true)} aria-label="全部替换"
            disabled={Boolean(replaceDisabledReason) || matches.length === 0 || truncated}
            title={replaceDisabledReason ?? (truncated ? '命中超过 1000 处，请缩小关键词' : '替换全部命中')}>
            全部替换
          </button>
          {onOpenWorkReplace ? (
            <button type="button" onClick={onOpenWorkReplace} title="作品级替换（先预览，再分章执行）">
              全书替换
            </button>
          ) : null}
        </div>
      ) : null}

      {optionsOpen ? (
        <div className="editor-find-bar__row editor-find-bar__options" role="group" aria-label="查找选项">
          <label>
            <input type="checkbox" checked={options.caseSensitive}
              onChange={(event) => setOptions((current) => ({ ...current, caseSensitive: event.target.checked }))} />
            区分大小写
          </label>
          <label title={wholeWordDisabled ? '中文不适用全词匹配' : '仅对拉丁字母/数字生效'}>
            <input type="checkbox" checked={options.wholeWord} disabled={wholeWordDisabled}
              onChange={(event) => setOptions((current) => ({ ...current, wholeWord: event.target.checked }))} />
            全词匹配
          </label>
          <label>
            <input type="checkbox" checked={options.regex}
              onChange={(event) => setOptions((current) => ({ ...current, regex: event.target.checked }))} />
            正则
          </label>
          {wholeWordDisabled ? <span className="editor-find-bar__hint">全词匹配仅对拉丁字母/数字生效</span> : null}
        </div>
      ) : null}

      {error ? <p className="editor-find-bar__error" role="alert">{error}</p> : null}
      {replaceDisabledReason && replaceOpen ? <p className="editor-find-bar__hint" role="status">{replaceDisabledReason}</p> : null}
      {truncated ? <p className="editor-find-bar__hint" role="status">命中超过 1000 处，请缩小关键词；全部替换已禁用。</p> : null}

      {confirming ? (
        <div className="editor-find-bar__confirm" role="dialog" aria-label="确认全部替换">
          <p>将替换 {truncated ? '超过 1000' : matches.length} 处，可用 Ctrl+Z 撤销。</p>
          <div className="editor-find-bar__confirm-actions">
            <button type="button" onClick={() => setConfirming(false)}>取消</button>
            <button type="button" onClick={confirmReplaceAll}>确认替换</button>
          </div>
        </div>
      ) : null}
    </div>
  );
}

/** 测试/宿主便捷：当前查找状态是否允许全部替换 */
export function canReplaceAll(snapshot: FindBarSnapshot, replaceDisabled: boolean): boolean {
  return !replaceDisabled && snapshot.matches.length > 0 && !snapshot.truncated;
}

/** 仅供测试：默认选项快照 */
export function defaultFindOptions(): FindOptions {
  return { ...DEFAULT_FIND_OPTIONS };
}

/** 供宿主计算替换按钮禁用原因（D6） */
export function replaceDisabledReason(input: {
  readOnly: boolean;
  saveState: 'conflict' | 'recovering' | 'saving' | 'saved';
  aiPreviewOpen: boolean;
  aiTaskRunning: boolean;
}): string | undefined {
  if (input.readOnly) return '只读章节不可替换';
  if (input.saveState === 'conflict') return '保存冲突未解决，暂不可替换';
  if (input.saveState === 'recovering') return '正在恢复章节，暂不可替换';
  if (input.aiTaskRunning || input.aiPreviewOpen) return 'AI 预览或任务进行中，暂不可替换';
  return undefined;
}
