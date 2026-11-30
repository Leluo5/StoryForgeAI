import { type Candidate } from '@storyforge/contracts';

// ───────────────────────────── 选区任务 SSE 订阅（T24） ─────────────────────────────
// 帧格式（apps/api/src/ai/ai-task.sse.ts）：`event: <type>\nid: <event_seq>\ndata: <json>\n\n`
// data 为 { id, task_id, event_seq, type, payload, created_at }，payload 是嵌套字段。
// 关键点：`candidate` 与 `snapshot` 都是具名事件，必须显式 addEventListener，
// 只挂 onmessage 收不到（与 M3a 的 subscribeTaskEvents 相同约定，但事件集不同，故单独实现）。

const root = '/api/v1/editor';
const part = encodeURIComponent;

/** 具名事件全集：传输层包装帧 snapshot + 7 类业务事件（含 candidate） */
export const SELECTION_EVENT_TYPES = [
  'snapshot',
  'queued',
  'running',
  'progress',
  'candidate',
  'succeeded',
  'failed',
  'cancelled'
] as const;

export type SelectionEventType = (typeof SELECTION_EVENT_TYPES)[number];

/** 归一化后的事件：seq 已解析（snapshot 帧 id 非数字时用 payload.event_seq 兜底） */
export interface SelectionEvent {
  seq: number;
  type: SelectionEventType;
  payload: Record<string, unknown>;
}

/** 首帧 snapshot 的 payload（传输层包装，非业务状态） */
export interface SelectionSnapshotPayload {
  status: string;
  event_seq: number;
  result_revision_set_id?: string | null;
  error?: { code: string; message: string } | null;
  attempts?: number;
  tool?: string;
}

export interface SelectionEventOptions {
  /** 断线补取游标：`?after_seq=` 显式重放；EventSource 自带的 Last-Event-ID 仍会同时生效 */
  since?: number | undefined;
  onEvent: (event: SelectionEvent) => void;
  onCandidate?: (candidate: Candidate, seq: number) => void;
  onStateChange?: (state: StreamState) => void;
}

export type StreamState = 'connecting' | 'open' | 'closed';

export interface SelectionEventStream {
  close: () => void;
  getState: () => StreamState;
}

/** candidate 事件 payload 的解析（失败视为脏帧，忽略而不中断订阅） */
const candidateFieldTypes = {
  candidate_id: 'string',
  index: 'number',
  kind: 'string',
  text: 'string',
  from: 'number',
  to: 'number'
} as const satisfies Record<'candidate_id' | 'index' | 'kind' | 'text' | 'from' | 'to', string>;

export function parseSelectionCandidate(payload: Record<string, unknown>): Candidate | null {
  const raw = payload.candidate;
  if (!raw || typeof raw !== 'object') return null;
  const item = raw as Record<string, unknown>;
  const ok = (Object.keys(candidateFieldTypes) as Array<keyof typeof candidateFieldTypes>).every(
    (key) => typeof item[key] === candidateFieldTypes[key]
  );
  return ok ? (item as unknown as Candidate) : null;
}

/** 订阅某个选区任务的事件流（SSE，带 cookie） */
export function subscribeSelectionEvents(taskId: string, options: SelectionEventOptions): SelectionEventStream {
  const query = options.since == null ? '' : `?after_seq=${encodeURIComponent(String(options.since))}`;
  const source = new EventSource(`${root}/selection-tasks/${part(taskId)}/events${query}`, { withCredentials: true });
  let closed = false;
  let state: StreamState = 'connecting';

  function setState(next: StreamState): void {
    if (closed || state === next) return;
    state = next;
    options.onStateChange?.(next);
  }

  function dispatch(rawType: string, rawId: string | null, data: string): void {
    let obj: Record<string, unknown>;
    try {
      obj = JSON.parse(data) as Record<string, unknown>;
    } catch {
      return;
    }
    const seq = resolveSeq(rawId, obj);
    const type = (SELECTION_EVENT_TYPES as readonly string[]).includes(rawType) ? (rawType as SelectionEventType) : null;
    if (!type) return;
    options.onEvent({ seq, type, payload: (obj.payload ?? {}) as Record<string, unknown> });
    if (type === 'candidate') {
      const candidate = parseSelectionCandidate((obj.payload ?? {}) as Record<string, unknown>);
      if (candidate) options.onCandidate?.(candidate, seq);
    }
  }

  source.onopen = () => setState('open');
  source.onerror = () => setState('connecting');
  // 后端只发具名事件（含 snapshot），无 message 帧，故不挂 onmessage
  for (const type of SELECTION_EVENT_TYPES) {
    source.addEventListener(type, (event) => {
      const messageEvent = event as MessageEvent<string>;
      dispatch(type, messageEvent.lastEventId || null, messageEvent.data);
    });
  }

  return {
    close: () => {
      if (closed) return;
      closed = true;
      source.close();
      state = 'closed';
      options.onStateChange?.('closed');
    },
    getState: () => state
  };
}

/** snapshot 帧 id 为 `snapshot-<taskId>`（非数字），需回落 payload.event_seq */
export function resolveSeq(rawId: string | null, obj: Record<string, unknown>): number {
  const fromId = rawId === null ? Number.NaN : Number(rawId);
  if (Number.isFinite(fromId)) return fromId;
  const fromObj = typeof obj.event_seq === 'number' ? obj.event_seq : typeof obj.seq === 'number' ? obj.seq : Number.NaN;
  return Number.isFinite(fromObj) ? fromObj : 0;
}