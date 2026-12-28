import {
  agentTaskEventSchema,
  appendAgentTaskMessageRequestSchema,
  appendAgentTaskMessageResponseSchema,
  confirmAgentTaskCandidateResponseSchema,
  createAgentTaskSessionRequestSchema,
  createAgentTaskSessionResponseSchema,
  generateAgentTaskCandidateRequestSchema,
  generateAgentTaskCandidateResponseSchema,
  getAgentTaskSessionResponseSchema,
  listAgentTaskSessionsQuerySchema,
  listAgentTaskSessionsResponseSchema,
  switchAgentTaskChannelRequestSchema,
  switchAgentTaskChannelResponseSchema,
  updateAgentTaskContextRequestSchema,
  updateAgentTaskContextResponseSchema,
  type AgentTaskEvent,
  type AppendAgentTaskMessageRequest,
  type CreateAgentTaskSessionRequest,
  type GenerateAgentTaskCandidateRequest,
  type ListAgentTaskSessionsQuery,
  type SwitchAgentTaskChannelRequest,
  type UpdateAgentTaskContextRequest
} from '@storyforge/contracts';
import { apiRequest } from '../api/client';

const root = '/api/v1/agent-task-sessions';
const part = encodeURIComponent;
const json = (method: string, body: unknown): RequestInit => ({ method, body: JSON.stringify(body) });

// ───────────────────────────── 会话与消息 ─────────────────────────────

/** 首次发送：创建会话并提交首轮消息（不发送不写库） */
export function createAgentTaskSession(input: CreateAgentTaskSessionRequest) {
  return apiRequest(
    root,
    createAgentTaskSessionResponseSchema,
    json('POST', createAgentTaskSessionRequestSchema.parse(input))
  );
}

/** 按作品 / 作用域 / 入口 / 状态列出会话（任务记录恢复） */
export function listAgentTaskSessions(query: ListAgentTaskSessionsQuery = {}) {
  const parsed = listAgentTaskSessionsQuerySchema.parse(query);
  const search = new URLSearchParams();
  if (parsed.work_id) search.set('work_id', parsed.work_id);
  if (parsed.scope) search.set('scope', parsed.scope);
  if (parsed.entry) search.set('entry', parsed.entry);
  if (parsed.status) search.set('status', parsed.status);
  if (parsed.page) search.set('page', String(parsed.page));
  if (parsed.page_size) search.set('page_size', String(parsed.page_size));
  const suffix = search.size ? `?${search.toString()}` : '';
  return apiRequest(`${root}${suffix}`, listAgentTaskSessionsResponseSchema);
}

/** 会话详情：会话、消息与候选 */
export function getAgentTaskSession(sessionId: string) {
  return apiRequest(`${root}/${part(sessionId)}`, getAgentTaskSessionResponseSchema);
}

/** 追加一轮用户消息并排队执行 */
export function appendAgentTaskMessage(sessionId: string, input: AppendAgentTaskMessageRequest) {
  return apiRequest(
    `${root}/${part(sessionId)}/messages`,
    appendAgentTaskMessageResponseSchema,
    json('POST', appendAgentTaskMessageRequestSchema.parse(input))
  );
}

/** 手动切换平台 / 模型通道（下一轮生效） */
export function switchAgentTaskChannel(sessionId: string, input: SwitchAgentTaskChannelRequest) {
  return apiRequest(
    `${root}/${part(sessionId)}/channel`,
    switchAgentTaskChannelResponseSchema,
    json('PATCH', switchAgentTaskChannelRequestSchema.parse(input))
  );
}

/** 更新可见上下文快照（从后续轮次生效） */
export function updateAgentTaskContext(sessionId: string, input: UpdateAgentTaskContextRequest) {
  return apiRequest(
    `${root}/${part(sessionId)}/context`,
    updateAgentTaskContextResponseSchema,
    json('PATCH', updateAgentTaskContextRequestSchema.parse(input))
  );
}

// ───────────────────────────── 候选 ─────────────────────────────

/** 生成候选：转换当前输出（convert）或重新调用 Agent（rerun） */
export function generateAgentTaskCandidate(sessionId: string, input: GenerateAgentTaskCandidateRequest) {
  return apiRequest(
    `${root}/${part(sessionId)}/candidates`,
    generateAgentTaskCandidateResponseSchema,
    json('POST', generateAgentTaskCandidateRequestSchema.parse(input))
  );
}

/** 确认候选（服务端幂等：重复确认返回已有结果） */
export function confirmAgentTaskCandidate(sessionId: string, candidateId: string) {
  return apiRequest(
    `${root}/${part(sessionId)}/candidates/${part(candidateId)}/confirm`,
    confirmAgentTaskCandidateResponseSchema,
    json('POST', {})
  );
}

// ───────────────────────────── 事件流（SSE） ─────────────────────────────

export type AgentTaskStreamState = 'connecting' | 'open' | 'closed';

export interface AgentTaskEventStream {
  close: () => void;
  getState: () => AgentTaskStreamState;
}

export interface SubscribeAgentTaskEventsOptions {
  /** 断线续传游标：只接收 seq > after 的事件 */
  after?: number;
  onEvent: (event: AgentTaskEvent) => void;
  onStateChange?: (state: AgentTaskStreamState) => void;
}

/**
 * 订阅某会话的事件流。同源/同域均带 cookie；断线由 EventSource 自动重连，
 * 重连后可配合 `after` 游标补取缺失事件。帧可能是默认 message，也可能是具名事件。
 */
export function subscribeAgentTaskEvents(
  sessionId: string,
  options: SubscribeAgentTaskEventsOptions
): AgentTaskEventStream {
  const after = options.after ?? 0;
  const suffix = after > 0 ? `?after=${encodeURIComponent(String(after))}` : '';
  const source = new EventSource(`${root}/${part(sessionId)}/events${suffix}`, { withCredentials: true });
  let state: AgentTaskStreamState = 'connecting';
  let closed = false;

  function setState(next: AgentTaskStreamState): void {
    if (closed || state === next) return;
    state = next;
    options.onStateChange?.(next);
  }

  function dispatch(data: string): void {
    let raw: unknown;
    try {
      raw = JSON.parse(data);
    } catch {
      return;
    }
    const parsed = agentTaskEventSchema.safeParse(raw);
    if (parsed.success) options.onEvent(parsed.data);
  }

  source.onopen = () => setState('open');
  source.onerror = () => setState('connecting');
  source.onmessage = (event) => dispatch(event.data);
  const namedTypes = [
    'message_delta',
    'message_completed',
    'turn_failed',
    'channel_switched',
    'channel_fallback',
    'candidate_created',
    'candidate_confirmed',
    'session_status'
  ] as const;
  for (const type of namedTypes) {
    source.addEventListener(type, (event) => dispatch((event as MessageEvent<string>).data));
  }

  return {
    close: () => {
      if (closed) return;
      closed = true;
      source.close();
      setState('closed');
    },
    getState: () => state
  };
}
