import {
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
  Optional
} from '@nestjs/common';
import { DataSource, type EntityManager } from 'typeorm';
import {
  AGENT_TASK_ERROR_CODES,
  type AppendAgentTaskMessageRequest,
  type AppendAgentTaskMessageResponse,
  type CreateAgentTaskSessionRequest,
  type CreateAgentTaskSessionResponse,
  type GetAgentTaskSessionResponse,
  type ListAgentTaskSessionsQuery,
  type ListAgentTaskSessionsResponse,
  type SwitchAgentTaskChannelRequest,
  type SwitchAgentTaskChannelResponse,
  type UpdateAgentTaskContextRequest,
  type UpdateAgentTaskContextResponse
} from '@storyforge/contracts';
import { AgentEntity } from '../database/agent.entity';
import { WorkEntity } from '../database/work.entity';
import { ChapterEntity } from '../database/chapter.entity';
import { AgentTaskSessionEntity } from '../database/agent-task-session.entity';
import { AgentTaskMessageEntity } from '../database/agent-task-message.entity';
import { AgentTaskCandidateEntity } from '../database/agent-task-candidate.entity';
import { AgentTaskEventService } from './agent-task-event.service';
import { toAgentTaskCandidate, toAgentTaskMessage, toAgentTaskSession } from './agent-task.mappers';
import { AuditService } from '../revision/audit.service';
import {
  AGENT_TASK_TURN_QUEUE,
  type AgentTaskTurnQueuePort
} from './agent-task-turn.queue';
import { resolveManualSwitchState } from './agent-channel.router';

const DEFAULT_PAGE_SIZE = 20;

/**
 * 会话服务（Agent 任务浮窗 P0 骨架，技术方案 §3 / §4 / §7）。
 * 负责：首次发送创建会话并锁定 Agent、追加消息、手动切换通道（下一轮生效）、
 * 更新可见上下文、列出与查询会话。真实轮次执行（平台/模型通道）由 P1 在此骨架之上接入。
 * 所有读写按 `author_id` 隔离，归属不匹配统一 404。
 */
@Injectable()
export class AgentTaskSessionService {
  constructor(
    @Inject(DataSource) private readonly dataSource: DataSource,
    @Inject(AgentTaskEventService) private readonly eventService: AgentTaskEventService,
    // 轮次入队端口（P1-5）：未装配/入队失败不影响会话创建，任务可在恢复路径重新入队
    @Optional()
    @Inject(AGENT_TASK_TURN_QUEUE)
    private readonly turnQueue?: AgentTaskTurnQueuePort,
    @Optional() @Inject(AuditService) private readonly auditService?: AuditService
  ) {}

  // ── 首次发送：创建会话、锁定 Agent、写入首轮用户消息与排队助手消息 ──

  async createSession(
    authorId: string,
    input: CreateAgentTaskSessionRequest
  ): Promise<CreateAgentTaskSessionResponse> {
    const result = await this.dataSource.transaction(async (manager) => {
      await this.assertScopeOwnership(manager, authorId, input);

      // 首次发送即开始任务：Agent 锁定、会话进入 running、首轮消息入队
      const channel = input.channel;
      const sessionRepo = manager.getRepository(AgentTaskSessionEntity);
      const savedSession = await sessionRepo.save(
        sessionRepo.create({
          author_id: authorId,
          work_id: input.work_id ?? null,
          chapter_id: input.chapter_id ?? null,
          scope: input.scope,
          entry: input.entry,
          agent_id: input.agent_id,
          agent_locked_at: new Date(),
          channel,
          channel_source: channel === 'model' ? 'manual_model' : 'default_platform',
          platform_session_ref: {},
          context: input.context ?? {},
          status: 'running',
          last_turn_no: 1
        })
      );

      const messageRepo = manager.getRepository(AgentTaskMessageEntity);
      const userMessage = await messageRepo.save(
        messageRepo.create({
          session_id: savedSession.id,
          turn_no: 1,
          role: 'user',
          content: input.message,
          status: 'succeeded',
          channel: null,
          agent_id: null,
          model_catalog_id: null,
          error: null,
          metadata: {}
        })
      );
      const assistantMessage = await messageRepo.save(
        messageRepo.create({
          session_id: savedSession.id,
          turn_no: 1,
          role: 'assistant',
          content: '',
          status: 'queued',
          channel,
          agent_id: input.agent_id,
          model_catalog_id: null,
          error: null,
          metadata: {}
        })
      );

      await this.eventService.append(
        savedSession.id,
        'session_status',
        { status: 'running', turn_no: 1 },
        manager
      );

      await this.auditService?.record(
        authorId,
        'agent_task_session_create',
        'agent_task_session',
        savedSession.id,
        {
          scope: input.scope,
          entry: input.entry,
          agent_id: input.agent_id,
          channel,
          channel_source: savedSession.channel_source
        },
        input.work_id ?? undefined,
        manager
      );

      return {
        session: toAgentTaskSession(savedSession),
        messages: [toAgentTaskMessage(userMessage), toAgentTaskMessage(assistantMessage)]
      };
    });

    // 事务提交后入队：入队失败不影响会话创建（已落库为 queued，可恢复重入队）
    await this.turnQueue?.enqueue({ sessionId: result.session.id, turnNo: 1 }).catch(() => undefined);
    return result;
  }

  // ── 追加一轮用户消息（Agent 已锁定，后续轮次沿用会话当前 Agent 与通道） ──

  async appendMessage(
    authorId: string,
    sessionId: string,
    input: AppendAgentTaskMessageRequest
  ): Promise<AppendAgentTaskMessageResponse> {
    const result = await this.dataSource.transaction(async (manager) => {
      const session = await this.loadOwnedSessionForUpdate(manager, authorId, sessionId);
      if (session.status === 'cancelled') {
        throw new ConflictException({
          code: AGENT_TASK_ERROR_CODES.SESSION_CANCELLED,
          message: '会话已取消，无法继续发送消息'
        });
      }

      const turnNo = session.last_turn_no + 1;
      session.last_turn_no = turnNo;
      session.status = 'running';
      await manager.getRepository(AgentTaskSessionEntity).save(session);

      const messageRepo = manager.getRepository(AgentTaskMessageEntity);
      const userMessage = await messageRepo.save(
        messageRepo.create({
          session_id: sessionId,
          turn_no: turnNo,
          role: 'user',
          content: input.content,
          status: 'succeeded',
          channel: null,
          agent_id: null,
          model_catalog_id: null,
          error: null,
          metadata: {}
        })
      );
      const assistantMessage = await messageRepo.save(
        messageRepo.create({
          session_id: sessionId,
          turn_no: turnNo,
          role: 'assistant',
          content: '',
          status: 'queued',
          channel: session.channel,
          agent_id: session.agent_id,
          model_catalog_id: null,
          error: null,
          metadata: {}
        })
      );

      await this.eventService.append(
        sessionId,
        'session_status',
        { status: 'running', turn_no: turnNo },
        manager
      );

      return {
        messages: [toAgentTaskMessage(userMessage), toAgentTaskMessage(assistantMessage)]
      };
    });

    const turnNo = result.messages[0]!.turn_no;
    await this.turnQueue?.enqueue({ sessionId, turnNo }).catch(() => undefined);
    return result;
  }

  // ── 手动切换通道（下一轮生效；不追改已完成轮次） ──

  async switchChannel(
    authorId: string,
    sessionId: string,
    input: SwitchAgentTaskChannelRequest
  ): Promise<SwitchAgentTaskChannelResponse> {
    return this.dataSource.transaction(async (manager) => {
      const session = await this.loadOwnedSessionForUpdate(manager, authorId, sessionId);
      if (session.status === 'cancelled') {
        throw new ConflictException({
          code: AGENT_TASK_ERROR_CODES.CHANNEL_SWITCH_INVALID,
          message: '会话已取消，无法切换通道'
        });
      }

      // 手动切回平台会覆盖此前的 quota_fallback 来源标记；从模型切回平台时清空旧平台会话标识，
      // 下一轮由平台适配器新建平台会话并带入本地会话摘要（不伪造模型轮次历史）
      const previousChannel = session.channel;
      const nextState = resolveManualSwitchState(input.channel);
      const resetPlatformSession =
        nextState.channel === 'platform' &&
        (previousChannel === 'model' || session.channel_source === 'quota_fallback');
      session.channel = nextState.channel;
      session.channel_source = nextState.channel_source;
      if (resetPlatformSession) {
        session.platform_session_ref = {};
      }
      const saved = await manager.getRepository(AgentTaskSessionEntity).save(session);

      await this.eventService.append(
        sessionId,
        'channel_switched',
        {
          channel: nextState.channel,
          channel_source: nextState.channel_source,
          effective: 'next_turn',
          platform_session_reset: resetPlatformSession
        },
        manager
      );

      await this.auditService?.record(
        authorId,
        'agent_task_channel_switch',
        'agent_task_session',
        sessionId,
        {
          from: previousChannel,
          to: nextState.channel,
          channel_source: nextState.channel_source,
          platform_session_reset: resetPlatformSession
        },
        session.work_id ?? undefined,
        manager
      );

      return { session: toAgentTaskSession(saved) };
    });
  }

  // ── 更新可见上下文快照（从后续轮次生效；不修改原作品数据） ──

  async updateContext(
    authorId: string,
    sessionId: string,
    input: UpdateAgentTaskContextRequest
  ): Promise<UpdateAgentTaskContextResponse> {
    return this.dataSource.transaction(async (manager) => {
      const session = await this.loadOwnedSessionForUpdate(manager, authorId, sessionId);
      session.context = input.context ?? {};
      const saved = await manager.getRepository(AgentTaskSessionEntity).save(session);
      return { session: toAgentTaskSession(saved) };
    });
  }

  // ── 查询：按作品 / scope / entry / 状态列出会话（任务记录恢复） ──

  async listSessions(
    authorId: string,
    query: ListAgentTaskSessionsQuery
  ): Promise<ListAgentTaskSessionsResponse> {
    const page = query.page ?? 1;
    const pageSize = query.page_size ?? DEFAULT_PAGE_SIZE;
    const qb = this.dataSource
      .getRepository(AgentTaskSessionEntity)
      .createQueryBuilder('s')
      .where('s.author_id = :authorId', { authorId });
    if (query.work_id) qb.andWhere('s.work_id = :workId', { workId: query.work_id });
    if (query.scope) qb.andWhere('s.scope = :scope', { scope: query.scope });
    if (query.entry) qb.andWhere('s.entry = :entry', { entry: query.entry });
    if (query.status) qb.andWhere('s.status = :status', { status: query.status });

    const [rows, total] = await qb
      .orderBy('s.updated_at', 'DESC')
      .skip((page - 1) * pageSize)
      .take(pageSize)
      .getManyAndCount();

    return { sessions: rows.map(toAgentTaskSession), total, page, page_size: pageSize };
  }

  // ── 查询：会话 + 消息 + 候选（恢复会话详情） ──

  async getSession(authorId: string, sessionId: string): Promise<GetAgentTaskSessionResponse> {
    const session = await this.dataSource
      .getRepository(AgentTaskSessionEntity)
      .findOneBy({ id: sessionId, author_id: authorId });
    if (!session) {
      throw new NotFoundException({
        code: AGENT_TASK_ERROR_CODES.SESSION_NOT_FOUND,
        message: '会话不存在'
      });
    }
    const [messages, candidates] = await Promise.all([
      this.dataSource.getRepository(AgentTaskMessageEntity).find({
        where: { session_id: sessionId },
        // 同轮次 user 在 assistant 之前展示（role 降序：'user' > 'assistant'）
        order: { turn_no: 'ASC', role: 'DESC' }
      }),
      this.dataSource.getRepository(AgentTaskCandidateEntity).find({
        where: { session_id: sessionId },
        order: { created_at: 'DESC' }
      })
    ]);
    return {
      session: toAgentTaskSession(session),
      messages: messages.map(toAgentTaskMessage),
      candidates: candidates.map(toAgentTaskCandidate)
    };
  }

  // ── 内部：归属校验与行锁读取 ──

  /** 校验作品 / 章节 / Agent 归属；不存在或不属于当前作者统一 404 */
  private async assertScopeOwnership(
    manager: EntityManager,
    authorId: string,
    input: CreateAgentTaskSessionRequest
  ): Promise<void> {
    const agent = await manager.getRepository(AgentEntity).findOneBy({
      id: input.agent_id,
      author_id: authorId
    });
    if (!agent) {
      throw new NotFoundException({
        code: AGENT_TASK_ERROR_CODES.AGENT_NOT_FOUND,
        message: 'Agent 不存在或不属于当前作者'
      });
    }

    if (input.work_id) {
      const owned = await manager
        .getRepository(WorkEntity)
        .createQueryBuilder('w')
        .where('w.id = :workId', { workId: input.work_id })
        .andWhere('w.author_id = :authorId', { authorId })
        .getExists();
      if (!owned) {
        throw new NotFoundException({
          code: AGENT_TASK_ERROR_CODES.WORK_NOT_FOUND,
          message: '作品不存在或不属于当前作者'
        });
      }
    }

    if (input.chapter_id) {
      const chapter = await manager.getRepository(ChapterEntity).findOneBy({ id: input.chapter_id });
      if (!chapter) {
        throw new NotFoundException({
          code: AGENT_TASK_ERROR_CODES.CHAPTER_NOT_FOUND,
          message: '章节不存在'
        });
      }
      if (input.work_id && chapter.work_id !== input.work_id) {
        throw new NotFoundException({
          code: AGENT_TASK_ERROR_CODES.CHAPTER_NOT_FOUND,
          message: '章节不属于当前作品'
        });
      }
      const workOwned = await manager
        .getRepository(WorkEntity)
        .createQueryBuilder('w')
        .where('w.id = :workId', { workId: chapter.work_id })
        .andWhere('w.author_id = :authorId', { authorId })
        .getExists();
      if (!workOwned) {
        throw new NotFoundException({
          code: AGENT_TASK_ERROR_CODES.CHAPTER_NOT_FOUND,
          message: '章节不属于当前作者'
        });
      }
    }
  }

  /** 在事务内按作者归属读取并锁定会话行（FOR UPDATE） */
  private async loadOwnedSessionForUpdate(
    manager: EntityManager,
    authorId: string,
    sessionId: string
  ): Promise<AgentTaskSessionEntity> {
    const session = await manager
      .getRepository(AgentTaskSessionEntity)
      .createQueryBuilder('s')
      .where('s.id = :sessionId', { sessionId })
      .andWhere('s.author_id = :authorId', { authorId })
      .setLock('pessimistic_write')
      .getOne();
    if (!session) {
      throw new NotFoundException({
        code: AGENT_TASK_ERROR_CODES.SESSION_NOT_FOUND,
        message: '会话不存在'
      });
    }
    return session;
  }
}
