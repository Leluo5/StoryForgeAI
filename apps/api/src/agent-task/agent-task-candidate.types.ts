import type {
  AgentTaskCandidateKind,
  AgentTaskCandidateMode,
  AgentTaskChannel,
  AgentTaskError,
  AgentTaskScope
} from '@storyforge/contracts';
import type { AgentTaskSessionEntity } from '../database/agent-task-session.entity';
import type { AgentTaskMessageEntity } from '../database/agent-task-message.entity';
import type { AgentTaskCandidateEntity } from '../database/agent-task-candidate.entity';
import type { AgentEntity } from '../database/agent.entity';

/** 候选载荷非法（字段不合法 / 来源消息不完整 / 输出为空） */
export class AgentTaskCandidateInvalidError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AgentTaskCandidateInvalidError';
  }
}

/** 生成任务候选转换输入 */
export interface GenerationConvertInput {
  session: AgentTaskSessionEntity;
  sourceMessage: AgentTaskMessageEntity;
  content: string;
  mode: AgentTaskCandidateMode;
  channel: AgentTaskChannel;
}

export interface GenerationTaskAdapter {
  readonly scope: AgentTaskScope;
  /** Agent 未配置 system_prompt 时使用的任务模板 */
  readonly template: string;
  /** 初始上下文快照（不修改原作品数据） */
  initialContext(session: Pick<AgentTaskSessionEntity, 'work_id' | 'chapter_id' | 'context'>): Record<string, unknown>;
  /** 转换助手消息为生成任务候选载荷；非法输出抛 AgentTaskCandidateInvalidError */
  convert(input: GenerationConvertInput): Record<string, unknown>;
}

/** 候选持久化端口（单测注入内存替身，运行时为 TypeORM 实现） */
export interface AgentTaskCandidateStorePort {
  loadOwnedSession(authorId: string, sessionId: string): Promise<AgentTaskSessionEntity | null>;
  loadAgent(agentId: string): Promise<AgentEntity | null>;
  loadMessage(sessionId: string, messageId: string): Promise<AgentTaskMessageEntity | null>;
  listMessages(sessionId: string): Promise<AgentTaskMessageEntity[]>;
  createCandidate(input: {
    session_id: string;
    source_message_id: string;
    mode: AgentTaskCandidateMode;
    kind: AgentTaskCandidateKind;
    scope: AgentTaskScope;
    payload: Record<string, unknown>;
  }): Promise<AgentTaskCandidateEntity>;
  findCandidate(sessionId: string, candidateId: string): Promise<AgentTaskCandidateEntity | null>;
  saveCandidate(candidate: AgentTaskCandidateEntity): Promise<AgentTaskCandidateEntity>;
  updateSession(
    sessionId: string,
    patch: Partial<
      Pick<AgentTaskSessionEntity, 'channel' | 'channel_source' | 'platform_session_ref' | 'status'>
    >
  ): Promise<void>;
}

export const AGENT_TASK_CANDIDATE_STORE = Symbol('AGENT_TASK_CANDIDATE_STORE');

/** 生成任务候选确认后的既有载体写入端口 */
export interface GenerationCarrierWriteInput {
  authorId: string;
  session: AgentTaskSessionEntity;
  candidate: AgentTaskCandidateEntity;
  payload: Record<string, unknown>;
}

export interface GenerationCarrierWriteResult {
  ai_task_id?: string | null;
  revision_set_id?: string | null;
}

export interface AgentTaskGenerationCarrierPort {
  write(input: GenerationCarrierWriteInput): Promise<GenerationCarrierWriteResult>;
}

export const AGENT_TASK_GENERATION_CARRIER = Symbol('AGENT_TASK_GENERATION_CARRIER');

/** 专用任务执行器端口（桥接既有服务；单元测试可注入替身） */
export interface AgentTaskSpecializedExecutorPort {
  execute(input: {
    authorId: string;
    session: AgentTaskSessionEntity;
    candidateId: string;
    scope: AgentTaskScope;
    draft: Record<string, unknown>;
  }): Promise<Record<string, unknown>>;
}

export const AGENT_TASK_SPECIALIZED_EXECUTORS = Symbol('AGENT_TASK_SPECIALIZED_EXECUTORS');

/** 通道调用失败时向上抛出的结构化错误（保留浮窗错误码，不含凭据） */
export class AgentTaskChannelError extends Error {
  constructor(readonly detail: AgentTaskError) {
    super(detail.message);
    this.name = 'AgentTaskChannelError';
  }
}
