import { useCallback, useEffect, useRef, useState, type JSX } from 'react';
import {
  CHARACTER_MAP_TYPE_FALLBACK_SAMPLE_LIMIT,
  type AiTask,
  type AiTaskStatus,
  type CharacterMapTask,
  type CharacterMapTaskSummary
} from '@storyforge/contracts';
import { retryAiTask } from '../ai/ai-client';
import { Spinner } from '@storyforge/ui';
import type { CharacterClient } from './character-client';
import { characterErrorMessage } from './character-state';
import { describeEntryLaunchFailure, launchAgentTaskEntry } from '../agent-task/agent-task-entry-adapter';
import './character-map-ai.css';

// M4-T8 AI 建图：发起建图 → 轮询任务状态 → 成功刷新版图 / 失败重试 / 长耗时兜底
// 后端 scope='character_map'：只基于已入库角色生成关系边（origin='ai'），不新建角色。

const STATUS_LABEL: Record<AiTaskStatus, string> = {
  queued: '已入队，等待执行',
  running: '正在分析角色并生成关系',
  succeeded: '已完成',
  failed: '失败',
  cancelled: '已取消'
};

/** 轮询间隔与上限：后端真实生成无百分比进度，按任务状态轮询；超限后交还作者手动刷新 */
const DEFAULT_POLL_INTERVAL_MS = 1500;
const DEFAULT_MAX_POLLS = 40;

type Phase = 'idle' | 'active' | 'succeeded' | 'failed' | 'stalled';

interface Props {
  workId: string;
  /** 关闭时保留组件状态与轮询，重新打开可继续查看进度 */
  open: boolean;
  /** 仅用于判断可建图角色数（少于 2 个后端直接返回空结果） */
  characters: { id: string }[];
  client: CharacterClient;
  onClose: () => void;
  /** 建图成功后刷新版图（关系由后端直接落库） */
  onCompleted: () => void | Promise<void>;
  /** 失败重试：默认走 AI 任务统一 retry 端点，测试可注入 */
  retryTask?: (workId: string, taskId: string) => Promise<{ task: AiTask }>;
  pollIntervalMs?: number;
  maxPolls?: number;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Zod 解析失败（后端返回非法结构）给出可读提示，不把超长校验信息抛给作者 */
function mapError(cause: unknown): string {
  if (cause instanceof Error && cause.name === 'ZodError') {
    return '服务返回的数据格式异常，请稍后重试';
  }
  return characterErrorMessage(cause);
}

function failureMessage(task: AiTask): string {
  const raw = task.error?.message;
  if (typeof raw === 'string' && raw.trim()) return raw;
  return task.status === 'cancelled' ? '建图任务已取消' : 'AI 建图失败，请重试';
}

/** 成功统计口径：新增 = relations_created；跳过 = 缺失角色 + 自环 + 重复 + 类型未知 */
function summaryText(summary: CharacterMapTaskSummary | null): string | null {
  if (!summary) return null;
  const skipped =
    summary.relations_skipped_missing_char +
    summary.relations_skipped_self +
    summary.relations_skipped_dup +
    summary.relations_skipped_unknown_type;
  return `新增 ${summary.relations_created} 条 / 跳过 ${skipped} 条`;
}

/**
 * 批次 5 T5.1：类型回退与输入截断的可观测提示。
 * 两个字段均为可选，缺省时不产生任何条目，旧事件展示与改造前一致。
 */
function observabilityNotices(summary: CharacterMapTaskSummary | null): string[] {
  if (!summary) return [];
  const notices: string[] = [];
  const fallback = summary.type_fallbacks;
  if (fallback) {
    const samples = fallback.samples.slice(0, CHARACTER_MAP_TYPE_FALLBACK_SAMPLE_LIMIT);
    notices.push(
      `有 ${fallback.count} 条关系的原始类型无法识别，已按首个可用类型建边（原始类型：${samples.join('、')}）`
    );
  }
  if (summary.input_truncated) {
    notices.push('本次建图角色清单超过单次上限，输入已截断，仅部分角色参与生成');
  }
  return notices;
}

export function CharacterMapAi(props: Props): JSX.Element | null {
  const {
    workId,
    open,
    characters,
    client,
    onClose,
    onCompleted,
    retryTask = retryAiTask,
    pollIntervalMs = DEFAULT_POLL_INTERVAL_MS,
    maxPolls = DEFAULT_MAX_POLLS
  } = props;

  const [phase, setPhase] = useState<Phase>('idle');
  const [taskId, setTaskId] = useState<string | null>(null);
  const [task, setTask] = useState<CharacterMapTask | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [elapsed, setElapsed] = useState(0);
  const [checks, setChecks] = useState(0);
  // 每次发起 / 重试 / 刷新递增；旧轮询看到 token 不一致即退出，避免重复轮询与卸载后写状态
  const runRef = useRef(0);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      runRef.current += 1;
    };
  }, []);

  useEffect(() => {
    if (phase !== 'active') return;
    const timer = window.setInterval(() => setElapsed((value) => value + 1), 1000);
    return () => window.clearInterval(timer);
  }, [phase]);

  const refreshBoard = useCallback(async (): Promise<void> => {
    try {
      await onCompleted();
    } catch {
      // 关系已由后端落库，版图刷新失败不改变建图结果；作者可稍后手动刷新
    }
  }, [onCompleted]);

  const applyTask = useCallback(async (next: CharacterMapTask, token: number): Promise<boolean> => {
    if (!mountedRef.current || runRef.current !== token) return true;
    setTask(next);
    if (next.status === 'succeeded') {
      setPhase('succeeded');
      setError('');
      await refreshBoard();
      return true;
    }
    if (next.status === 'failed' || next.status === 'cancelled') {
      setPhase('failed');
      setError(failureMessage(next));
      return true;
    }
    setPhase('active');
    return false;
  }, [refreshBoard]);

  const poll = useCallback(async (id: string, token: number): Promise<void> => {
    for (let attempt = 0; attempt < maxPolls; attempt += 1) {
      if (attempt > 0) await sleep(pollIntervalMs);
      if (!mountedRef.current || runRef.current !== token) return;
      let next: CharacterMapTask;
      try {
        next = await client.getCharacterMapTask(workId, id);
      } catch (cause) {
        if (!mountedRef.current || runRef.current !== token) return;
        setError(mapError(cause));
        setPhase('stalled');
        return;
      }
      if (!mountedRef.current || runRef.current !== token) return;
      setChecks(attempt + 1);
      if (await applyTask(next, token)) return;
    }
    if (mountedRef.current && runRef.current === token) setPhase('stalled');
  }, [applyTask, client, maxPolls, pollIntervalMs, workId]);

  const start = useCallback(async (): Promise<void> => {
    if (busy) return;
    if (characters.length < 2) {
      setError('至少需要 2 个角色才能建图');
      return;
    }
    // P3-4：开关开启时建图任务打开浮窗（专用任务草案走角色建图执行器），不调用旧 character-map 接口
    const launch = await launchAgentTaskEntry({
      scope: 'character_map',
      entry: 'character',
      title: '角色建图 · 角色',
      workId,
      context: { work_id: workId, character_ids: characters.map((item) => item.id) },
      prefillMessage: '请为当前作品的角色建立关系版图。'
    });
    if (launch.opened) return;
    if (launch.reason !== 'disabled') {
      setError(describeEntryLaunchFailure(launch));
      return;
    }
    setBusy(true);
    setError('');
    setTask(null);
    setTaskId(null);
    setPhase('idle');
    setElapsed(0);
    setChecks(0);
    const token = ++runRef.current;
    try {
      const { aiTaskId } = await client.generateCharacterMap(workId);
      if (!mountedRef.current || runRef.current !== token) return;
      setTaskId(aiTaskId);
      setPhase('active');
      void poll(aiTaskId, token);
    } catch (cause) {
      if (!mountedRef.current || runRef.current !== token) return;
      setError(mapError(cause));
    } finally {
      if (mountedRef.current) setBusy(false);
    }
  }, [busy, characters.length, client, poll, workId]);

  const retry = useCallback(async (): Promise<void> => {
    if (busy || !taskId) return;
    setBusy(true);
    setError('');
    setElapsed(0);
    setChecks(0);
    const token = ++runRef.current;
    try {
      await retryTask(workId, taskId);
      if (!mountedRef.current || runRef.current !== token) return;
      setTask(null);
      setPhase('active');
      void poll(taskId, token);
    } catch (cause) {
      if (!mountedRef.current || runRef.current !== token) return;
      setError(mapError(cause));
      setPhase('failed');
    } finally {
      if (mountedRef.current) setBusy(false);
    }
  }, [busy, poll, retryTask, taskId, workId]);

  const refresh = useCallback((): void => {
    if (busy || !taskId) return;
    setError('');
    setPhase('active');
    const token = ++runRef.current;
    void poll(taskId, token);
  }, [busy, poll, taskId]);

  const insufficient = characters.length < 2;
  const statusText = task ? STATUS_LABEL[task.status] : '正在提交建图任务';
  const successSummary = task?.summary ? summaryText(task.summary) : null;
  const notices = phase === 'succeeded' ? observabilityNotices(task?.summary ?? null) : [];

  if (!open) return null;

  return (
    <div
      className="character-map-ai"
      role="dialog"
      aria-modal="true"
      aria-label="AI 建图"
      aria-busy={phase === 'active'}
    >
      <div className="character-map-ai__head">
        <h3>AI 建图</h3>
        <button type="button" onClick={onClose}>关闭 AI 建图</button>
      </div>
      <p className="character-map-ai__hint">
        AI 读取当前作品已入库角色并推断角色关系，结果直接写入角色关系（来源标记为 AI），不会新建角色。
      </p>

      {insufficient ? (
        <p className="character-map-ai__empty" role="status">至少需要 2 个角色才能建图，请先新建角色。</p>
      ) : null}
      {error ? <p className="character-map-ai__error" role="alert">{error}</p> : null}

      {phase === 'active' ? (
        <div
          className="character-map-ai__progress"
          role="progressbar"
          aria-label="建图进度"
          aria-valuetext={`${statusText}，已等待 ${elapsed} 秒`}
        >
          {/* W4：自建 spinner 收编 ui Spinner（decorative——状态文案由右侧 role=status 播报） */}
          <Spinner size="sm" decorative />
          <span role="status">{statusText}，已等待 {elapsed} 秒</span>
          {checks > 0 ? <span className="character-map-ai__check">第 {checks} 次状态检查</span> : null}
        </div>
      ) : null}

      {phase === 'succeeded' ? (
        <p className="character-map-ai__status" role="status">
          {successSummary
            ? `建图完成：${successSummary}，版图已刷新。`
            : '建图完成，版图已刷新。若没有新增连线，可能是关系已存在或本次没有可用结果。'}
        </p>
      ) : null}
      {notices.length > 0 ? (
        <ul className="character-map-ai__notices" aria-label="建图补充说明">
          {notices.map((notice) => (
            <li key={notice}>{notice}</li>
          ))}
        </ul>
      ) : null}
      {phase === 'stalled' ? (
        <p className="character-map-ai__status" role="status">
          建图仍在进行中，可稍后刷新状态查看结果。
        </p>
      ) : null}

      <div className="character-map-ai__actions">
        {phase === 'idle' ? (
          <button type="button" disabled={busy || insufficient} onClick={() => void start()}>
            {busy ? '提交中…' : '开始建图'}
          </button>
        ) : null}
        {phase === 'failed' ? (
          <button type="button" disabled={busy} onClick={() => void retry()}>
            {busy ? '重试中…' : '重试'}
          </button>
        ) : null}
        {phase === 'stalled' ? (
          <button type="button" disabled={busy} onClick={refresh}>刷新状态</button>
        ) : null}
        {phase === 'succeeded' ? (
          <>
            <button type="button" disabled={busy || insufficient} onClick={() => void start()}>重新建图</button>
            <button type="button" disabled={busy} onClick={() => void refreshBoard()}>刷新版图</button>
          </>
        ) : null}
        {phase === 'active' ? (
          <button type="button" onClick={onClose}>后台继续</button>
        ) : null}
      </div>
    </div>
  );
}
