import { Inject, Injectable } from '@nestjs/common';
import { DataSource, type QueryDeepPartialEntity } from 'typeorm';
import type { AgentTaskMessageStatus } from '@storyforge/contracts';
import { AgentTaskSessionEntity } from '../database/agent-task-session.entity';
import { AgentTaskMessageEntity } from '../database/agent-task-message.entity';
import { AgentEntity } from '../database/agent.entity';

/** 一轮执行的持久化快照（会话 + Agent + 助手占位消息 + 会话全部消息） */
export interface AgentTaskTurnSnapshot {
  session: AgentTaskSessionEntity;
  agent: AgentEntity;
  assistantMessage: AgentTaskMessageEntity;
  /** 按 turn_no 升序、同轮 user 在 assistant 之前的全部消息 */
  history: AgentTaskMessageEntity[];
}

export interface AgentTaskMessagePatch {
  content?: string;
  channel?: string | null;
  model_catalog_id?: string | null;
  error?: Record<string, unknown> | null;
  metadata?: Record<string, unknown>;
}

export type AgentTaskSessionPatch = Partial<
  Pick<
    AgentTaskSessionEntity,
    'channel' | 'channel_source' | 'platform_session_ref' | 'status'
  >
>;

export interface AgentTaskTurnStorePort {
  loadTurn(sessionId: string, turnNo: number): Promise<AgentTaskTurnSnapshot | null>;
  markMessageStatus(
    messageId: string,
    status: AgentTaskMessageStatus,
    patch?: AgentTaskMessagePatch
  ): Promise<void>;
  updateSession(sessionId: string, patch: AgentTaskSessionPatch): Promise<void>;
}

export const AGENT_TASK_TURN_STORE = Symbol('AGENT_TASK_TURN_STORE');

/** 轮次存储（P1-5）：TypeORM 实现；单测可注入内存替身验证执行器状态机 */
@Injectable()
export class AgentTaskTurnStore implements AgentTaskTurnStorePort {
  constructor(@Inject(DataSource) private readonly dataSource: DataSource) {}

  async loadTurn(sessionId: string, turnNo: number): Promise<AgentTaskTurnSnapshot | null> {
    const session = await this.dataSource
      .getRepository(AgentTaskSessionEntity)
      .findOneBy({ id: sessionId });
    if (!session) return null;

    const assistantMessage = await this.dataSource
      .getRepository(AgentTaskMessageEntity)
      .findOneBy({ session_id: sessionId, turn_no: turnNo, role: 'assistant' });
    if (!assistantMessage) return null;

    const agent = await this.dataSource
      .getRepository(AgentEntity)
      .findOneBy({ id: session.agent_id });
    if (!agent) {
      throw new Error(`Agent 不存在：${session.agent_id}`);
    }

    const history = await this.dataSource.getRepository(AgentTaskMessageEntity).find({
      where: { session_id: sessionId },
      // 同轮次 user 在 assistant 之前（role 降序：'user' > 'assistant'）
      order: { turn_no: 'ASC', role: 'DESC' }
    });
    return { session, agent, assistantMessage, history };
  }

  async markMessageStatus(
    messageId: string,
    status: AgentTaskMessageStatus,
    patch: AgentTaskMessagePatch = {}
  ): Promise<void> {
    await this.dataSource.getRepository(AgentTaskMessageEntity).update(
      { id: messageId },
      {
        status,
        ...(patch.content !== undefined ? { content: patch.content } : {}),
        ...(patch.channel !== undefined ? { channel: patch.channel } : {}),
        ...(patch.model_catalog_id !== undefined ? { model_catalog_id: patch.model_catalog_id } : {}),
        ...(patch.error !== undefined ? { error: patch.error } : {}),
        ...(patch.metadata !== undefined ? { metadata: patch.metadata } : {})
      } as QueryDeepPartialEntity<AgentTaskMessageEntity>
    );
  }

  async updateSession(sessionId: string, patch: AgentTaskSessionPatch): Promise<void> {
    await this.dataSource
      .getRepository(AgentTaskSessionEntity)
      .update({ id: sessionId }, patch as QueryDeepPartialEntity<AgentTaskSessionEntity>);
  }
}
