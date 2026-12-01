import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Candidate } from '@storyforge/contracts';

import { createCandidateActions, gateAccept, type ActionContext, type CandidateActions } from './actions';
import {
  acceptSelectionCandidate,
  cancelSelectionTask,
  createSelectionTask,
  getSelectionTask,
  rejectSelectionCandidate,
  type SelectionTaskRequest,
  type SelectionTaskSnapshot
} from './selection-tasks';
import { type SelectionEvent, type SelectionEventStream, type StreamState, subscribeSelectionEvents } from './selection-events';
import { createRequestId } from '../lib/request-id';

// ───────────────────────────── 选区任务状态机（T24） ─────────────────────────────
// 状态表来自技术方案 §5.2：候选区 idle / loading / loaded / empty / failed。
// 失败只保留 code + message（不显 details），重连后按 Last-Event-ID / after_seq 重放。

export type SelectionPhase = 'idle' | 'loading' | 'loaded' | 'empty' | 'failed';

export interface SelectionTaskError {
  code: string;
  message: string;
  retryable: boolean;
}

export interface SelectionTaskState {
  phase: SelectionPhase;
  taskId: string | null;
  /** 本次任务发起时使用的 base_version（与快照一致，不接受以当前文档版本替代） */
  baseVersion: number | null;
  /** 按到达顺序去重后的候选（DoD D18：candidate_id 去重） */
  candidates: Candidate[];
  /** 当前展示的候选下标（多候选切换） */
  activeIndex: number;
  /** 服务端处理阶段：context 组装上下文 / generate 生成 */
  stage: 'context' | 'generate' | null;
  percent: number | null;
  error: SelectionTaskError | null;
  streamState: StreamState | 'none';
  /** 任务是否已到终态（succeeded / failed / cancelled） */
  finished: boolean;
  /** 任务被取消（已产候选保留但不可再接受） */
  cancelled: boolean;
}

export const initialSelectionTaskState: SelectionTaskState = {
  phase: 'idle',
  taskId: null,
  baseVersion: null,
  candidates: [],
  activeIndex: 0,
  stage: null,
  percent: null,
  error: null,
  streamState: 'none',
  finished: false,
  cancelled: false
};

export interface SelectionTaskDeps {
  createTask?: typeof createSelectionTask;
  getTask?: typeof getSelectionTask;
  acceptCandidate?: typeof acceptSelectionCandidate;
  rejectCandidate?: typeof rejectSelectionCandidate;
  cancelTask?: typeof cancelSelectionTask;
  subscribe?: typeof subscribeSelectionEvents;
  onError?: (error: Error) => void;
}

/** 外部上下文：只读状态与文档当前版本（用于 T26 门禁，调用方按需注入） */
export interface SelectionActionContextInput {
  readonly?: boolean;
  documentVersion?: number | null;
}

export function buildActionContext(state: SelectionTaskState, external: SelectionActionContextInput = {}): ActionContext {
  return {
    readonly: Boolean(external.readonly),
    taskId: state.taskId,
    baseVersion: state.baseVersion,
    documentVersion: external.documentVersion ?? state.baseVersion,
    finished: state.finished,
    /** 失败与取消都不可再接受残留候选 */
    failed: state.phase === 'failed' || state.cancelled
  };
}

export interface StartSelectionTaskInput extends SelectionTaskRequest {
  /** 断线后重启订阅的游标；首次发起不使用 */
  resumeFrom?: number | undefined;
}

export interface SelectionTaskApi extends SelectionTaskState {
  start: (input: StartSelectionTaskInput) => Promise<string | null>;
  /** 换一批：终止当前订阅后以新 client_request_id 重新发起（T26 再生成） */
  regenerate: (input: StartSelectionTaskInput) => Promise<string | null>;
  setActiveCandidate: (index: number) => void;
  accept: (candidateId: string, idempotencyKey?: string) => Promise<{ revisionSetId: string; chapterVersion: number } | null>;
  reject: (candidateId: string) => Promise<boolean>;
  cancel: () => Promise<boolean>;
  /** 断线后按游标重放（DoD D18） */
  resume: (sinceSeq: number) => void;
  reset: () => void;
  /** T26：预览操作条动作（已过门禁，失败/拦截以 ActionOutcome 回传） */
  actions: CandidateActions;
}

export function useSelectionTask(deps: SelectionTaskDeps = {}, context: SelectionActionContextInput = {}): SelectionTaskApi {
  const [state, setState] = useState<SelectionTaskState>(initialSelectionTaskState);
  const streamRef = useRef<SelectionEventStream | null>(null);
  const seenRef = useRef<Set<string>>(new Set());
  const seqRef = useRef(0);
  const stateRef = useRef<SelectionTaskState>(initialSelectionTaskState);
  stateRef.current = state;
  const depsRef = useRef(deps);
  depsRef.current = deps;
  const contextRef = useRef(context);
  contextRef.current = context;
  /** 最近一次发起入参：再生成用同一采集快照换一批 */
  const lastInputRef = useRef<StartSelectionTaskInput | null>(null);

  const closeStream = useCallback(() => {
    streamRef.current?.close();
    streamRef.current = null;
  }, []);

  const handleEvent = useCallback((event: SelectionEvent) => {
    const current = depsRef.current;
    if (event.seq > seqRef.current) seqRef.current = event.seq;
    const payload = event.payload;

    switch (event.type) {
      case 'snapshot': {
        // 首帧为传输层包装：状态与游标已同步，若本地无候选则用快照补取（防订阅晚于事件）
        const snapshotPayload = payload as unknown as { status?: string; error?: { code: string; message: string } | null };
        const snapshotError = snapshotPayload.error ?? null;
        if (snapshotError) {
          setState((prev) => ({
            ...prev,
            phase: 'failed',
            finished: true,
            error: { code: snapshotError.code, message: snapshotError.message, retryable: true }
          }));
        } else if ((snapshotPayload.status === 'succeeded' || snapshotPayload.status === 'failed' || snapshotPayload.status === 'cancelled') && stateRef.current.candidates.length === 0 && !stateRef.current.finished) {
          void backfillCandidates(stateRef.current.taskId, current.getTask, current.onError, (snapshot) => {
            setState((prev) => mergeSnapshot(prev, snapshot));
          });
        }
        break;
      }
      case 'queued':
        setState((prev) => ({ ...prev, phase: prev.candidates.length > 0 ? 'loaded' : 'loading' }));
        break;
      case 'running': {
        const stage = payload.stage === 'context' || payload.stage === 'generate' ? payload.stage : null;
        setState((prev) => ({ ...prev, stage, phase: prev.candidates.length > 0 ? 'loaded' : 'loading' }));
        break;
      }
      case 'progress':
        setState((prev) => ({ ...prev, percent: typeof payload.percent === 'number' ? payload.percent : prev.percent }));
        break;
      case 'candidate': {
        const candidate = payload.candidate as Candidate | undefined;
        if (!candidate?.candidate_id) break;
        // DoD D18：重放会重发同一 candidate，按 candidate_id 去重
        if (seenRef.current.has(candidate.candidate_id)) break;
        seenRef.current.add(candidate.candidate_id);
        setState((prev) => ({
          ...prev,
          phase: 'loaded',
          candidates: [...prev.candidates, candidate],
          activeIndex: prev.activeIndex === prev.candidates.length ? prev.activeIndex : prev.activeIndex
        }));
        break;
      }
      case 'succeeded':
        setState((prev) => ({
          ...prev,
          finished: true,
          percent: 100,
          phase: prev.candidates.length > 0 ? 'loaded' : 'empty'
        }));
        break;
      case 'failed':
        setState((prev) => ({
          ...prev,
          finished: true,
          phase: 'failed',
          // 只保留 code + message；details 不下发（技术方案 §5.2）
          error: {
            code: String(payload.code ?? 'unknown'),
            message: String(payload.message ?? '生成失败'),
            retryable: Boolean(payload.retryable)
          }
        }));
        break;
      case 'cancelled':
        setState((prev) => ({
          ...prev,
          finished: true,
          cancelled: true,
          phase: prev.candidates.length > 0 ? 'loaded' : 'idle'
        }));
        break;
      default:
        break;
    }
  }, []);

  const openStream = useCallback(
    (taskId: string, since?: number) => {
      closeStream();
      const subscribe = depsRef.current.subscribe ?? subscribeSelectionEvents;
      streamRef.current = subscribe(taskId, {
        ...(since == null ? {} : { since }),
        onEvent: handleEvent,
        onStateChange: (next) => setState((prev) => ({ ...prev, streamState: next }))
      });
    },
    [closeStream, handleEvent]
  );

  const start = useCallback(
    async (input: StartSelectionTaskInput): Promise<string | null> => {
      const current = depsRef.current;
      const { resumeFrom, ...request } = input;
      lastInputRef.current = input;
      // 重置去重集合与游标：新任务的事件序列与旧任务无关
      seenRef.current = new Set();
      seqRef.current = 0;
      if (resumeFrom != null) seqRef.current = resumeFrom;

      try {
        const created = await (current.createTask ?? createSelectionTask)(request);
        const taskId = created.task_id;
        setState({
          ...initialSelectionTaskState,
          phase: 'loading',
          taskId,
          baseVersion: request.base_version,
          streamState: 'connecting'
        });
        openStream(taskId, resumeFrom);
        return taskId;
      } catch (error) {
        setState((prev) => ({
          ...prev,
          phase: 'failed',
          finished: true,
          error: { code: 'request_failed', message: errorMessage(error), retryable: true }
        }));
        return null;
      }
    },
    [openStream]
  );

  const setActiveCandidate = useCallback((index: number) => {
    setState((prev) => (index >= 0 && index < prev.candidates.length ? { ...prev, activeIndex: index } : prev));
  }, []);

  const accept = useCallback(
    async (candidateId: string, idempotencyKey?: string) => {
      const current = depsRef.current;
      const { taskId, baseVersion } = stateRef.current;
      if (!taskId || baseVersion == null) return null;
      // 门禁（只读 / 生成中 / 版本冲突）：拦截时不发请求、预览保持不动
      if (gateAccept(buildActionContext(stateRef.current, contextRef.current))) return null;
      const result = await (current.acceptCandidate ?? acceptSelectionCandidate)(taskId, candidateId, baseVersion, idempotencyKey);
      // 版本推进以后端响应为准（不以 SSE 事件为准，防事件乱序）
      setState((prev) => ({ ...prev, baseVersion: result.chapter_version, phase: 'idle', finished: true }));
      return { revisionSetId: result.revision_set_id, chapterVersion: result.chapter_version };
    },
    []
  );

  const reject = useCallback(async (candidateId: string): Promise<boolean> => {
    const current = depsRef.current;
    const { taskId } = stateRef.current;
    if (!taskId) return false;
    try {
      await (current.rejectCandidate ?? rejectSelectionCandidate)(taskId, candidateId);
      return true;
    } catch (error) {
      depsRef.current.onError?.(error instanceof Error ? error : new Error(errorMessage(error)));
      return false;
    }
  }, []);

  const cancel = useCallback(async (): Promise<boolean> => {
    const { taskId } = stateRef.current;
    if (!taskId) return false;
    try {
      await (depsRef.current.cancelTask ?? cancelSelectionTask)(taskId);
      closeStream();
      setState((prev) => ({
        ...prev,
        finished: true,
        cancelled: true,
        phase: prev.candidates.length > 0 ? 'loaded' : 'idle'
      }));
      return true;
    } catch (error) {
      depsRef.current.onError?.(error instanceof Error ? error : new Error(errorMessage(error)));
      return false;
    }
  }, [closeStream]);

  const resume = useCallback((sinceSeq: number) => {
    const { taskId } = stateRef.current;
    if (!taskId) return;
    openStream(taskId, sinceSeq);
  }, [openStream]);

  const reset = useCallback(() => {
    closeStream();
    seenRef.current = new Set();
    seqRef.current = 0;
    setState(initialSelectionTaskState);
  }, [closeStream]);

  useEffect(() => closeStream, [closeStream]);

  // 预览操作条动作（T26）：门禁与请求收口在 createCandidateActions；
  // context 用 getter 读取，保证每次动作执行都按最新任务状态判门禁
  const actions = useMemo<CandidateActions>(
    () =>
      createCandidateActions(
        () => buildActionContext(stateRef.current, contextRef.current),
        {
          accept: (taskId, candidateId, idempotencyKey) => {
            const { baseVersion } = stateRef.current;
            if (baseVersion == null) return Promise.resolve(null);
            return (depsRef.current.acceptCandidate ?? acceptSelectionCandidate)(taskId, candidateId, baseVersion, idempotencyKey).then(
              (result) => {
                // 版本推进以后端响应为准（不以 SSE 事件为准，防事件乱序）
                setState((prev) => ({ ...prev, baseVersion: result.chapter_version, phase: 'idle', finished: true }));
                return { revisionSetId: result.revision_set_id, chapterVersion: result.chapter_version };
              }
            );
          },
          reject: (taskId, candidateId) =>
            Promise.resolve((depsRef.current.rejectCandidate ?? rejectSelectionCandidate)(taskId, candidateId)).then(() => true),
          regenerate: async () => {
            const input = lastInputRef.current;
            if (!input) return false;
            // 换一批必须换幂等键：沿用旧 client_request_id 会被服务端去重成同一任务
            const next = { ...input, client_request_id: createRequestId() };
            lastInputRef.current = next;
            return (await start(next)) !== null;
          }
        }
      ),
    []
  );

  return useMemo(
    () => ({
      ...state,
      start,
      regenerate: start,
      setActiveCandidate,
      accept,
      reject,
      cancel,
      resume,
      reset,
      actions
    }),
    [state, start, setActiveCandidate, accept, reject, cancel, resume, reset, actions]
  );
}

// ───────────────────────────── 内部工具 ─────────────────────────────

/** 候选区为空但已到终态时，用 HTTP 快照补取（SSE 断线/晚订阅的兜底） */
async function backfillCandidates(
  taskId: string | null,
  getTask: SelectionTaskDeps['getTask'],
  onError: SelectionTaskDeps['onError'],
  apply: (snapshot: SelectionTaskSnapshot) => void
): Promise<void> {
  if (!taskId) return;
  try {
    apply(await (getTask ?? getSelectionTask)(taskId));
  } catch (error) {
    onError?.(error instanceof Error ? error : new Error(errorMessage(error)));
  }
}

function mergeSnapshot(prev: SelectionTaskState, snapshot: SelectionTaskSnapshot): SelectionTaskState {
  const fresh = snapshot.candidates.filter((item) => !prev.candidates.some((exist) => exist.candidate_id === item.candidate_id));
  const candidates = [...prev.candidates, ...fresh];
  return {
    ...prev,
    taskId: snapshot.task_id,
    baseVersion: snapshot.base_version,
    candidates,
    phase: candidates.length > 0 ? 'loaded' : prev.phase === 'failed' ? 'failed' : 'empty',
    finished: true
  };
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : '未知错误';
}