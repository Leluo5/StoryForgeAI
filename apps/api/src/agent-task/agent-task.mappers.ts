import type {
  AgentTaskCandidate,
  AgentTaskError,
  AgentTaskEvent,
  AgentTaskMessage,
  AgentTaskSession
} from '@storyforge/contracts';
import type { AgentTaskSessionEntity } from '../database/agent-task-session.entity';
import type { AgentTaskMessageEntity } from '../database/agent-task-message.entity';
import type { AgentTaskCandidateEntity } from '../database/agent-task-candidate.entity';
import type { AgentTaskEventEntity } from '../database/agent-task-event.entity';

// 实体 ↔ 契约映射（Agent 任务浮窗 P0）
// 枚举列在 DB 以 varchar 存储、由迁移 CHECK 约束；这里收敛为契约联合类型。

export function toAgentTaskSession(entity: AgentTaskSessionEntity): AgentTaskSession {
  return {
    id: entity.id,
    author_id: entity.author_id,
    work_id: entity.work_id,
    chapter_id: entity.chapter_id,
    scope: entity.scope as AgentTaskSession['scope'],
    entry: entity.entry as AgentTaskSession['entry'],
    agent_id: entity.agent_id,
    agent_locked_at: entity.agent_locked_at ? entity.agent_locked_at.toISOString() : null,
    channel: entity.channel as AgentTaskSession['channel'],
    channel_source: entity.channel_source as AgentTaskSession['channel_source'],
    platform_session_ref: entity.platform_session_ref ?? {},
    context: entity.context ?? {},
    status: entity.status as AgentTaskSession['status'],
    last_turn_no: entity.last_turn_no,
    created_at: entity.created_at.toISOString(),
    updated_at: entity.updated_at.toISOString()
  };
}

export function toAgentTaskMessage(entity: AgentTaskMessageEntity): AgentTaskMessage {
  return {
    id: entity.id,
    session_id: entity.session_id,
    turn_no: entity.turn_no,
    role: entity.role as AgentTaskMessage['role'],
    content: entity.content,
    status: entity.status as AgentTaskMessage['status'],
    channel: entity.channel as AgentTaskMessage['channel'],
    agent_id: entity.agent_id,
    model_catalog_id: entity.model_catalog_id,
    error: (entity.error as AgentTaskError | null) ?? null,
    metadata: entity.metadata ?? {},
    created_at: entity.created_at.toISOString(),
    updated_at: entity.updated_at.toISOString()
  };
}

export function toAgentTaskCandidate(entity: AgentTaskCandidateEntity): AgentTaskCandidate {
  return {
    id: entity.id,
    session_id: entity.session_id,
    source_message_id: entity.source_message_id,
    mode: entity.mode as AgentTaskCandidate['mode'],
    kind: entity.kind as AgentTaskCandidate['kind'],
    scope: entity.scope as AgentTaskCandidate['scope'],
    payload: entity.payload ?? {},
    status: entity.status as AgentTaskCandidate['status'],
    ai_task_id: entity.ai_task_id,
    revision_set_id: entity.revision_set_id,
    submission_ref: entity.submission_ref,
    confirmed_by: entity.confirmed_by,
    confirmed_at: entity.confirmed_at ? entity.confirmed_at.toISOString() : null,
    created_at: entity.created_at.toISOString(),
    updated_at: entity.updated_at.toISOString()
  };
}

export function toAgentTaskEvent(entity: AgentTaskEventEntity): AgentTaskEvent {
  return {
    id: entity.id,
    session_id: entity.session_id,
    seq: entity.seq,
    type: entity.type as AgentTaskEvent['type'],
    payload: entity.payload ?? {},
    created_at: entity.created_at.toISOString()
  };
}
