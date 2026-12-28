import { Inject, Injectable } from '@nestjs/common';
import { DataSource, type QueryDeepPartialEntity } from 'typeorm';
import type { AgentTaskCandidateKind, AgentTaskCandidateMode, AgentTaskScope } from '@storyforge/contracts';
import { AgentTaskSessionEntity } from '../database/agent-task-session.entity';
import { AgentTaskMessageEntity } from '../database/agent-task-message.entity';
import { AgentTaskCandidateEntity } from '../database/agent-task-candidate.entity';
import { AgentEntity } from '../database/agent.entity';
import type { AgentTaskCandidateStorePort } from './agent-task-candidate.types';

/**
 * 候选存储（P2）：TypeORM 实现。
 * 会话/消息/候选读写均按 author_id 隔离由调用方先行校验；单测可注入内存替身。
 */
@Injectable()
export class AgentTaskCandidateStore implements AgentTaskCandidateStorePort {
  constructor(@Inject(DataSource) private readonly dataSource: DataSource) {}

  loadOwnedSession(authorId: string, sessionId: string): Promise<AgentTaskSessionEntity | null> {
    return this.dataSource
      .getRepository(AgentTaskSessionEntity)
      .findOneBy({ id: sessionId, author_id: authorId });
  }

  loadAgent(agentId: string): Promise<AgentEntity | null> {
    return this.dataSource.getRepository(AgentEntity).findOneBy({ id: agentId });
  }

  loadMessage(sessionId: string, messageId: string): Promise<AgentTaskMessageEntity | null> {
    return this.dataSource
      .getRepository(AgentTaskMessageEntity)
      .findOneBy({ id: messageId, session_id: sessionId });
  }

  listMessages(sessionId: string): Promise<AgentTaskMessageEntity[]> {
    return this.dataSource.getRepository(AgentTaskMessageEntity).find({
      where: { session_id: sessionId },
      order: { turn_no: 'ASC', role: 'DESC' }
    });
  }

  async createCandidate(input: {
    session_id: string;
    source_message_id: string;
    mode: AgentTaskCandidateMode;
    kind: AgentTaskCandidateKind;
    scope: AgentTaskScope;
    payload: Record<string, unknown>;
  }): Promise<AgentTaskCandidateEntity> {
    const repo = this.dataSource.getRepository(AgentTaskCandidateEntity);
    const entity = repo.create({
      ...input,
      status: 'pending',
      ai_task_id: null,
      revision_set_id: null,
      submission_ref: null,
      confirmed_by: null,
      confirmed_at: null
    });
    return repo.save(entity);
  }

  findCandidate(sessionId: string, candidateId: string): Promise<AgentTaskCandidateEntity | null> {
    return this.dataSource
      .getRepository(AgentTaskCandidateEntity)
      .findOneBy({ id: candidateId, session_id: sessionId });
  }

  saveCandidate(candidate: AgentTaskCandidateEntity): Promise<AgentTaskCandidateEntity> {
    return this.dataSource.getRepository(AgentTaskCandidateEntity).save(candidate);
  }

  async updateSession(
    sessionId: string,
    patch: Partial<
      Pick<AgentTaskSessionEntity, 'channel' | 'channel_source' | 'platform_session_ref' | 'status'>
    >
  ): Promise<void> {
    await this.dataSource
      .getRepository(AgentTaskSessionEntity)
      .update({ id: sessionId }, patch as QueryDeepPartialEntity<AgentTaskSessionEntity>);
  }
}
