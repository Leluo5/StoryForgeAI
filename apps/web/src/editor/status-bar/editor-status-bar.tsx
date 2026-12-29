import { useCallback, useEffect, useRef, useState } from 'react';
import { showToast } from '../lib/toast';
import type { DecorationTier } from '../decorations/tier';

// ─────────────────────────── 底栏状态栏（T13） ───────────────────────────
// 真源：M-Ed-1 交互细则 §3.11 + §4.4 字数/目标 FSM + DoD D10。
//
// - 底栏常驻：本章字数、今日新增（会话级）、章节目标进度条。
// - 目标：未设置不显示进度条；设置入口在状态栏「目标」轻量弹层。
// - 达标：进度条满格 + 一次轻提示（Toast 3s），不弹窗、不抢焦点、不重复提示（§4.4 reached）。
// - 纯展示 + 目标设置回调；字数由 useCharacterCount 提供（§2.2 组件职责）。

/** 目标设置 localStorage 键（按作者全局，不按作品隔离，同 §3.13 记忆键惯例） */
export const GOAL_STORAGE_KEY = 'editor.statusBar.goal';

export interface EditorSessionStats {
  startedAt: number;
  netChars: number;
  effectiveMinutes: number;
  chaptersOpened: number;
  currentChapterChars: number;
}

export interface EditorStatusBarProps {
  /** 本章字数（规范化口径） */
  chars: number;
  /** 今日新增（会话级） */
  todayChars: number;
  /** 当前保存态（用于状态栏显示，可选） */
  saveStatus?: string;
  /** 焦点模式是否开启（§3.10 焦点模式状态栏精简） */
  isFocus?: boolean;
  /** 当前装饰级别（T06；未传入时不显示装饰控制区） */
  decorationTier?: DecorationTier;
  /** 手动恢复装饰到 L0（T06；取消手动锁定并重置自动判定） */
  onRestoreDecorations?: () => void;
  /** 切换性能模式（T06；L0/L1/L2 ↔ L3） */
  onTogglePerformanceMode?: () => void;
  /** 打开键位设置面板（M-Ed-4 T06；缺省不渲染按钮） */
  onOpenShortcuts?: () => void;
  /** W3 6b 会话统计（editor.sessionStats 开启时传入；缺省保留旧「今日 +N」） */
  sessionStats?: EditorSessionStats | undefined;
}

interface GoalState {
  /** 目标字数；未设置（null）则不显示进度条 */
  goal: number | null;
  /** 目标是否已达成且提示过（§4.4 reached：只提示一次） */
  reached: boolean;
}

function readGoal(): number | null {
  try {
    const raw = localStorage.getItem(GOAL_STORAGE_KEY);
    if (!raw) return null;
    const value = Number(raw);
    return Number.isFinite(value) && value > 0 ? Math.floor(value) : null;
  } catch {
    return null;
  }
}

function writeGoal(goal: number | null): void {
  try {
    if (goal === null) localStorage.removeItem(GOAL_STORAGE_KEY);
    else localStorage.setItem(GOAL_STORAGE_KEY, String(goal));
  } catch {
    // localStorage 不可用时静默（目标是增强，非阻断）
  }
}

/** 字数格式化：千分位 + 「字」（同 chapter-tree 惯例） */
function formatCount(count: number): string {
  return `${count.toLocaleString('zh-CN')} 字`;
}

/** T06 装饰档位元信息：文案与语义标签（aria-live 播报用） */
const TIER_META: Record<DecorationTier, { label: string; aria: string; detail: string }> = {
  L0: { label: '完整', aria: '装饰完整', detail: '全部装饰正常显示' },
  L1: { label: '轻降', aria: '装饰轻降级', detail: '仅评论与归档标记以浮层显示' },
  L2: { label: '重降', aria: '装饰重降级', detail: '仅评论标记以浮层显示' },
  L3: { label: '性能模式', aria: '装饰性能模式', detail: '评论标记已隐藏，可从右侧面板访问' }
};

/** 降级（档位上升）时的一次性提示文案；L0 或手动恢复不提示 */
const TIER_DEGRADE_TOAST: Record<DecorationTier, string | null> = {
  L0: null,
  L1: '装饰已轻降级（长文）',
  L2: '装饰已重降级（性能下降）',
  L3: '已进入性能模式，评论标记已隐藏'
};

export function EditorStatusBar(props: EditorStatusBarProps): React.ReactElement {
  const {
    chars,
    todayChars,
    saveStatus,
    isFocus = false,
    decorationTier,
    onRestoreDecorations,
    onTogglePerformanceMode,
    onOpenShortcuts,
    sessionStats
  } = props;
  const [goal, setGoal] = useState<number | null>(readGoal);
  const [goalOpen, setGoalOpen] = useState(false);
  const [sessionOpen, setSessionOpen] = useState(false);
  const [goalInput, setGoalInput] = useState('');
  const goalInputRef = useRef<HTMLInputElement>(null);

  // 目标弹层打开时聚焦输入框（替代 autoFocus 属性；jsx-a11y/no-autofocus）
  useEffect(() => {
    if (goalOpen) goalInputRef.current?.focus();
  }, [goalOpen]);
  // §4.4 reached：达标只提示一次，字数回落再超时才再次提示
  const reachedRef = useRef(false);
  const prevCharsRef = useRef(chars);
  // T06：装饰档位变化时提示（用 prevTierRef 按档位去重：同档位不重复；
  // 回 L0 后再降级会再次提示）。首次挂载视为「从无到有」以播报当前降级档。
  const prevTierRef = useRef<DecorationTier | undefined>(undefined);

  // 达标检测：进度条满格 + 一次轻提示（§3.11 不弹窗、不抢焦点、不重复）
  useEffect(() => {
    if (goal === null || goal <= 0) return;
    if (chars >= goal) {
      if (!reachedRef.current) {
        reachedRef.current = true;
        showToast(`本章已达标 ${formatCount(goal)}`, { durationMs: 3000 });
      }
    } else {
      // 字数回落到目标以下 → 复位，允许再次达标提示（§4.4 reached）
      if (prevCharsRef.current >= goal) reachedRef.current = false;
    }
    prevCharsRef.current = chars;
  }, [chars, goal]);

  // T06：装饰档位变化时一次性提示（按档位去重：同档位不重复；回 L0 复位后再降级可再次提示）
  useEffect(() => {
    if (decorationTier === undefined) return;
    const prev = prevTierRef.current;
    if (prev === decorationTier) return;
    prevTierRef.current = decorationTier;
    if (decorationTier !== 'L0') {
      const text = TIER_DEGRADE_TOAST[decorationTier];
      if (text) showToast(text, { durationMs: 3000 });
    }
  }, [decorationTier]);

  const openGoalPanel = useCallback((): void => {
    setGoalInput(goal === null ? '' : String(goal));
    setGoalOpen(true);
  }, [goal]);

  const applyGoal = useCallback((): void => {
    const value = Number(goalInput);
    if (!Number.isFinite(value) || value <= 0) {
      // 无效输入视为清除目标
      setGoal(null);
      writeGoal(null);
      reachedRef.current = false;
    } else {
      const next = Math.floor(value);
      setGoal(next);
      writeGoal(next);
      reachedRef.current = false;
    }
    setGoalOpen(false);
  }, [goalInput]);

  const clearGoal = useCallback((): void => {
    setGoal(null);
    writeGoal(null);
    reachedRef.current = false;
    setGoalOpen(false);
  }, []);

  const progress = goal !== null && goal > 0 ? Math.min(1, chars / goal) : 0;
  const percent = Math.round(progress * 100);

  // 字数随输入高频变化：用 group 而非 status，避免读屏每 300ms 播报一次；保存状态由页头 SaveStatusView 承担
  return (
    <div className={`editor-status-bar${isFocus ? ' is-focus' : ''}`} role="group" aria-label="编辑器状态栏">
      <div className="status-counts">
        <span className="status-chars" title={`本章字数 ${chars}`}>{formatCount(chars)}</span>
        {sessionStats ? (
          <button
            type="button"
            className="status-today status-session"
            title="本次写作统计"
            aria-label="查看本次写作统计"
            onClick={() => setSessionOpen((open) => !open)}
          >
            本次 +{sessionStats.netChars} 字 · {sessionStats.effectiveMinutes} 分钟
          </button>
        ) : (
          <span className="status-today" title="今日新增（会话级）">今日 +{todayChars}</span>
        )}
      </div>

      {goal !== null && goal > 0 && (
        <div className="status-goal" title={`目标 ${formatCount(goal)} · 已完成 ${percent}%`}>
          <div className="status-goal-bar" role="progressbar" aria-valuenow={percent} aria-valuemin={0} aria-valuemax={100}>
            <div className="status-goal-fill" style={{ transform: `scaleX(${percent / 100})` }} />
          </div>
          <span className="status-goal-remain">剩 {Math.max(0, goal - chars)}</span>
        </div>
      )}

      {decorationTier !== undefined && (
        <div
          className={`status-decoration tier-${decorationTier.toLowerCase()}`}
          role="status"
          aria-live="polite"
          title={`装饰级别：${TIER_META[decorationTier].detail}`}
        >
          <span className="status-decoration-dot" aria-hidden="true" />
          <span className="status-decoration-label">{TIER_META[decorationTier].label}</span>
          {decorationTier === 'L3' && (
            <span className="status-decoration-hint">评论标记已隐藏</span>
          )}
        </div>
      )}

      <div className="status-right">
        {saveStatus && <span className="status-save">{saveStatus}</span>}
        {decorationTier !== undefined && (
          <>
            <button
              type="button"
              className="status-decoration-btn"
              onClick={onRestoreDecorations}
              aria-label="手动恢复装饰"
            >
              恢复装饰
            </button>
            <button
              type="button"
              className="status-decoration-btn"
              onClick={onTogglePerformanceMode}
              aria-label={decorationTier === 'L3' ? '退出性能模式' : '开启性能模式'}
            >
              {decorationTier === 'L3' ? '退出性能模式' : '性能模式'}
            </button>
          </>
        )}
        <button type="button" className="status-goal-btn" onClick={openGoalPanel} aria-label="设置目标">
          目标
        </button>
        {/* M-Ed-4 T06：键位设置入口（改键 / 恢复默认） */}
        {onOpenShortcuts && (
          <button type="button" className="status-goal-btn" onClick={onOpenShortcuts} aria-label="键位设置">
            键位
          </button>
        )}
      </div>

      {goalOpen && (
        <div className="status-goal-pop" role="dialog" aria-label="设置章节目标">
          <label htmlFor="goal-input">章节目标（字）</label>
          <input
            id="goal-input"
            ref={goalInputRef}
            type="number"
            min={1}
            value={goalInput}
            onChange={(event) => setGoalInput(event.target.value)}
            placeholder="如 3000"
          />
          <div className="status-goal-actions">
            <button type="button" onClick={clearGoal}>清除</button>
            <button type="button" onClick={() => setGoalOpen(false)}>取消</button>
            <button type="button" className="primary" onClick={applyGoal}>确定</button>
          </div>
        </div>
      )}

      {sessionStats && sessionOpen && (
        <div className="status-goal-pop status-session-pop" role="dialog" aria-label="本次写作统计">
          <p className="status-session-pop__title">本次写作</p>
          <dl>
            <dt>开始时间</dt>
            <dd>{new Date(sessionStats.startedAt).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })}</dd>
            <dt>有效写作时长</dt>
            <dd>{sessionStats.effectiveMinutes} 分钟</dd>
            <dt>净增字</dt>
            <dd>{sessionStats.netChars} 字</dd>
            <dt>当前章字数</dt>
            <dd>{sessionStats.currentChapterChars} 字</dd>
            <dt>本次打开章节</dt>
            <dd>{sessionStats.chaptersOpened} 章</dd>
          </dl>
          <div className="status-goal-actions">
            <button type="button" onClick={() => setSessionOpen(false)}>关闭</button>
          </div>
        </div>
      )}
    </div>
  );
}

export default EditorStatusBar;
