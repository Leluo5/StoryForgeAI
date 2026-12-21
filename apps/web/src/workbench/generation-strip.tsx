// ============================================================================
// M3c-13 A-4 · 生成态条带（右侧面板强化设计 §五后半）
// 依据：docs/04-功能交付档案/M3c-13-右侧面板强化/README.md §二「生成态条带未做」补充切片
//
// 职责：
//   - 生成中把任务压成右栏条带上的一行（进度点 + 任务名 + 已用时长 + 进度），右栏其他面板照常可用；
//   - 超过 5 秒追加「仍在生成」；
//   - 失败显示红色角标，点击展开错误，并提供进入生成面板重试的入口；
//   - 完成后转一次性确认条（查看结果 / 忽略），不长期占用右栏宽度。
//
// 边界：
//   - 生成面板可见时（activePanel='ai'）不渲染条带：任务详情由 AiTaskPanel 承担，避免两套展示；
//   - 只读 AiTask 契约与 SSE 事件，不新增接口、不写库；
//   - 拉取或订阅失败静默降级（条带是体验增强，不阻断写作）。
// ============================================================================

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { AiTask, AiTaskStatus } from '@storyforge/contracts';
import { listAiTasks, subscribeTaskEvents } from '../ai/ai-client';
import { extractTaskProgress, isTerminalTaskStatus } from '../ai/ai-task-events';
import { aiToolLabel } from '../ai/ai-tool-labels';
import type { PanelKey } from './panel-model';
import './generation-strip.css';

/** 超过该时长追加「仍在生成」（设计 §5.1） */
export const GENERATION_SLOW_MS = 5000;
/** 条带只关心最近几个任务：取最新一页即可判定活跃/终态 */
const STRIP_PAGE_SIZE = 5;

interface Props {
  workId: string;
  chapterId: string;
  /** 当前右栏面板；生成面板可见时条带让位 */
  activePanel: PanelKey;
  /** 进入生成面板（查看结果 / 展开错误 / 重试） */
  onOpenPanel: () => void;
  /** 上报生成态（供右栏五级优先级 ① 排序；不影响条带自身渲染） */
  onStateChange?: (state: 'generating' | 'error' | null) => void;
}

function isActiveStatus(status: AiTaskStatus): boolean {
  return status === 'queued' || status === 'running';
}

/** 已用时长文案：不足 1 分钟按秒，超过按「m 分 ss 秒」 */
export function formatElapsed(ms: number): string {
  const totalSeconds = Math.max(0, Math.floor(ms / 1000));
  if (totalSeconds < 60) return `${totalSeconds} 秒`;
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${minutes} 分 ${String(seconds).padStart(2, '0')} 秒`;
}

/** 失败原因：error.message / reason 优先，缺省给统一文案 */
function failureText(task: AiTask): string {
  const value = task.error?.message ?? task.error?.reason;
  return typeof value === 'string' && value.trim() ? value.trim() : '任务执行失败，可在生成面板重试。';
}

export function GenerationStrip({ workId, chapterId, activePanel, onOpenPanel, onStateChange }: Props) {
  const enabled = activePanel !== 'ai' && Boolean(chapterId);
  const [tasks, setTasks] = useState<AiTask[]>([]);
  const [progress, setProgress] = useState<number | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const [errorExpanded, setErrorExpanded] = useState(false);
  const [dismissedTaskId, setDismissedTaskId] = useState<string | null>(null);
  /** 本次挂载内观察到「活跃过」的任务：完成确认只对本次生成生效，刷新不回放历史终态 */
  const observedRef = useRef<Set<string>>(new Set());

  // 挂载 / 切换章节 / 从生成面板切走时拉一次：刷新后按任务态恢复是设计 §5.2 的验收项
  useEffect(() => {
    if (!enabled) {
      setTasks([]);
      setProgress(null);
      // 进入生成面板等于已看到结果/错误：清掉「活跃过」记录，切回时不重复弹确认条
      observedRef.current.clear();
      return;
    }
    let cancelled = false;
    void listAiTasks(workId, chapterId, { page: 1, page_size: STRIP_PAGE_SIZE })
      .then((result) => {
        if (cancelled) return;
        // 空列表且当前也为空时不触发重渲染（避免无生成时产生多余的状态更新）
        setTasks((current) => (current.length === 0 && result.tasks.length === 0 ? current : result.tasks));
        if (result.tasks.some((task) => isActiveStatus(task.status))) setNow(Date.now());
      })
      .catch(() => {
        // 拉取失败（含未登录 / 网络异常）静默不渲染，不影响写作
      });
    return () => {
      cancelled = true;
    };
  }, [enabled, workId, chapterId]);

  const activeTask = useMemo(
    () => tasks.find((task) => isActiveStatus(task.status)) ?? null,
    [tasks]
  );

  const applyTerminal = useCallback((taskId: string, status: AiTaskStatus, error?: unknown) => {
    setTasks((current) => current.map((item) => {
      if (item.id !== taskId) return item;
      const nextError = status === 'failed' && error && typeof error === 'object'
        ? (error as Record<string, unknown>)
        : item.error;
      return { ...item, status, error: nextError };
    }));
    setProgress(null);
  }, []);

  // 活跃任务订阅 SSE：进度与终态以服务端事件为准，与生成面板同一数据源
  useEffect(() => {
    if (!activeTask) return;
    observedRef.current.add(activeTask.id);
    setProgress(null);
    setNow(Date.now());
    let handle: { close: () => void } | null = null;
    try {
      handle = subscribeTaskEvents(workId, activeTask.id, {
        since: activeTask.event_seq,
        onEvent: (event) => {
          if (event.type === 'snapshot') {
            const status = typeof event.payload.status === 'string' ? event.payload.status : '';
            if (isTerminalTaskStatus(status)) {
              applyTerminal(activeTask.id, status as AiTaskStatus, event.payload.error);
            }
            return;
          }
          if (event.type === 'progress') {
            const next = extractTaskProgress(event.payload);
            if (next !== null) setProgress(next);
            return;
          }
          if (event.type === 'succeeded' || event.type === 'failed' || event.type === 'cancelled') {
            applyTerminal(activeTask.id, event.type, event.payload.error);
          }
        }
      });
    } catch {
      // EventSource 不可用（如受限环境）时保留轮询到的任务态，不抛错
      handle = null;
    }
    return () => {
      try {
        handle?.close();
      } catch {
        /* 关闭失败不影响卸载 */
      }
    };
  }, [workId, activeTask?.id, activeTask?.event_seq, applyTerminal]);

  // 已用时长每秒刷新一次（只在有活跃任务时开定时器）
  useEffect(() => {
    if (!activeTask) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [activeTask?.id]);

  /** 本次挂载内观察到终态的最新任务（完成确认 / 失败角标的来源） */
  const terminalTask = useMemo(() => {
    const observed = tasks.filter(
      (task) => observedRef.current.has(task.id) && isTerminalTaskStatus(task.status)
    );
    if (observed.length === 0) return null;
    return observed.reduce((latest, item) =>
      Date.parse(item.updated_at) >= Date.parse(latest.updated_at) ? item : latest
    );
  }, [tasks]);

  // 上报生成态（右栏五级优先级 ①）：生成中 / 失败未忽略 → 状态条；其余 null
  const reportedState: 'generating' | 'error' | null = !enabled
    ? null
    : activeTask
      ? 'generating'
      : terminalTask && terminalTask.status === 'failed' && dismissedTaskId !== terminalTask.id ? 'error' : null;
  useEffect(() => {
    onStateChange?.(reportedState);
  }, [reportedState, onStateChange]);

  if (!enabled) return null;
  if (activeTask) {
    const elapsedMs = Math.max(0, now - Date.parse(activeTask.created_at));
    const elapsed = formatElapsed(elapsedMs);
    const slow = elapsedMs >= GENERATION_SLOW_MS;
    const label = aiToolLabel(activeTask.tool);
    const percent = progress === null ? '' : ` · ${Math.round(progress)}%`;
    return (
      <div
        className={`generation-strip generation-strip--running${slow ? ' generation-strip--slow' : ''}`}
        data-testid="generation-strip"
        role="status"
        aria-live="polite"
      >
        <button
          type="button"
          className="generation-strip__main"
          title={`${label} · 已用 ${elapsed}${percent}`}
          aria-label={`生成中：${label}，已用 ${elapsed}${percent}`}
          onClick={onOpenPanel}
        >
          <span className="generation-strip__dot" aria-hidden="true" />
          <span className="generation-strip__state">{slow ? '仍在生成' : '生成中'}</span>
          <span className="generation-strip__label">{label}</span>
          <span className="generation-strip__meta">{elapsed}{percent}</span>
        </button>
      </div>
    );
  }

  if (!terminalTask || dismissedTaskId === terminalTask.id) return null;

  const terminalLabel = aiToolLabel(terminalTask.tool);

  if (terminalTask.status === 'failed') {
    return (
      <div
        className="generation-strip generation-strip--failed"
        data-testid="generation-strip"
        role="status"
      >
        <button
          type="button"
          className="generation-strip__main"
          aria-expanded={errorExpanded}
          title="展开失败原因"
          onClick={() => setErrorExpanded((value) => !value)}
        >
          <span className="generation-strip__badge" aria-hidden="true">!</span>
          <span className="generation-strip__state">生成失败</span>
          <span className="generation-strip__label">{terminalLabel}</span>
        </button>
        <button
          type="button"
          className="generation-strip__action"
          aria-label="忽略生成失败提示"
          onClick={() => setDismissedTaskId(terminalTask.id)}
        >
          忽略
        </button>
        {errorExpanded && (
          <div className="generation-strip__detail">
            <p className="generation-strip__error" role="alert">{failureText(terminalTask)}</p>
            <button type="button" className="generation-strip__action" onClick={onOpenPanel}>
              打开生成面板
            </button>
          </div>
        )}
      </div>
    );
  }

  // cancelled：用户主动取消，不弹确认条
  if (terminalTask.status !== 'succeeded') return null;

  return (
    <div className="generation-strip generation-strip--done" data-testid="generation-strip" role="status">
      <span className="generation-strip__state">生成完成</span>
      <span className="generation-strip__label">{terminalLabel}</span>
      <button type="button" className="generation-strip__action" onClick={onOpenPanel}>
        查看结果
      </button>
      <button
        type="button"
        className="generation-strip__action"
        onClick={() => setDismissedTaskId(terminalTask.id)}
      >
        忽略
      </button>
    </div>
  );
}
