import { Inject, Injectable, NotFoundException } from '@nestjs/common';
import { DataSource, type EntityManager } from 'typeorm';
import {
  AGENT_TASK_ERROR_CODES,
  type AgentTaskEvent,
  type AgentTaskPersistedEventType
} from '@storyforge/contracts';
import { AgentTaskEventEntity } from '../database/agent-task-event.entity';
import { AgentTaskSessionEntity } from '../database/agent-task-session.entity';
import { toAgentTaskEvent } from './agent-task.mappers';

/** 单次补取事件上限（SSE 断线续传分批读取） */
export const AGENT_TASK_EVENT_PAGE_LIMIT = 500;

/**
 * 会话事件服务（Agent 任务浮窗 P0，技术方案 §3.4）。
 * 事件是会话状态的持久化来源：关闭浮窗后继续执行、SSE 断线续传与任务记录恢复都读它。
 * `seq` 在事务内对会话行加锁后分配，保证 `(session_id, seq)` 唯一且单调。
 */
@Injectable()
export class AgentTaskEventService {
  constructor(@Inject(DataSource) private readonly dataSource: DataSource) {}

  /**
   * 追加一条会话事件。
   * 传入 `manager` 时复用调用方事务（会话服务创建会话 / 追加消息时同事务写入）；
   * 未传时自开事务。
   */
  async append(
    sessionId: string,
    type: AgentTaskPersistedEventType,
    payload: Record<string, unknown> = {},
    manager?: EntityManager
  ): Promise<AgentTaskEvent> {
    const write = async (m: EntityManager): Promise<AgentTaskEvent> => {
      // 锁会话行：同一会话的并发追加串行取号，避免撞唯一约束 (session_id, seq)
      const locked = (await m.query(
        'SELECT id FROM agent_task_sessions WHERE id = $1 FOR UPDATE',
        [sessionId]
      )) as Array<{ id: string }>;
      if (locked.length === 0) {
        throw new NotFoundException({
          code: AGENT_TASK_ERROR_CODES.SESSION_NOT_FOUND,
          message: '会话不存在'
        });
      }
      const nextRows = (await m.query(
        'SELECT COALESCE(MAX(seq), 0) + 1 AS next FROM agent_task_events WHERE session_id = $1',
        [sessionId]
      )) as Array<{ next: number | string }>;
      const seq = Number(nextRows[0]?.next ?? 1);
      const repo = m.getRepository(AgentTaskEventEntity);
      const saved = await repo.save(repo.create({ session_id: sessionId, seq, type, payload }));
      return toAgentTaskEvent(saved);
    };
    if (manager) return write(manager);
    return this.dataSource.transaction(write);
  }

  /**
   * 按 after 游标补取事件（seq 升序）。
   * 作者归属校验失败统一 404，不泄露会话是否存在。
   */
  async listEvents(authorId: string, sessionId: string, after = 0): Promise<AgentTaskEvent[]> {
    const session = await this.dataSource
      .getRepository(AgentTaskSessionEntity)
      .findOneBy({ id: sessionId, author_id: authorId });
    if (!session) {
      throw new NotFoundException({
        code: AGENT_TASK_ERROR_CODES.SESSION_NOT_FOUND,
        message: '会话不存在'
      });
    }
    const rows = await this.dataSource
      .getRepository(AgentTaskEventEntity)
      .createQueryBuilder('e')
      .where('e.session_id = :sessionId', { sessionId })
      .andWhere('e.seq > :after', { after })
      .orderBy('e.seq', 'ASC')
      .take(AGENT_TASK_EVENT_PAGE_LIMIT)
      .getMany();
    return rows.map(toAgentTaskEvent);
  }
}
