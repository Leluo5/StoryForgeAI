import { Inject, Injectable, Logger, NotFoundException, Optional, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { EventEmitter } from 'node:events';
import type Redis from 'ioredis';
import type { Request, Response } from 'express';
import { DataSource } from 'typeorm';
import type { AiTaskEvent, AiTaskEventType } from '@storyforge/contracts';
import { AiTaskEntity } from '../database/ai-task.entity';
import { AiTaskEventEntity } from '../database/ai-task-event.entity';
import { WorkEntity } from '../database/work.entity';
import { env } from '../config/env';

// ───────────────────────────── 事件总线 ─────────────────────────────

/** 事件总线 Redis 连接 token（06 域批次 6 / F-15；NODE_ENV=test 不提供 → 纯进程内实现） */
export const AI_TASK_EVENT_REDIS = Symbol('AI_TASK_EVENT_REDIS');

/**
 * 事件总线（06 域批次 6 / F-15，D-8=A）：进程内 EventEmitter + 可选的 Redis Pub/Sub 外置通道。
 *
 * 进程内通道（key = `task:${taskId}`）始终存在，保证单实例行为与改造前一致；
 * Redis 通道（channel = `ai-task:events:${taskId}`，含任务 ID）用于多实例下跨实例推送。
 *
 * 多实例语义：
 * - publish：先本地广播（行为不变），再向 Redis 频道 PUBLISH，供其他实例的订阅者接收；
 * - subscribe：本地注册 + 订阅 Redis 频道，收到消息后反序列化并回灌本地广播（回声由 SSE 端
 *   按 event_seq 去重，见 handleEvents 的 listener）；
 * - 断线重连：ioredis 自动重连（指数退避），订阅模式连接断连后自动重订阅；
 * - Redis 不可达时 publish 不抛错（事件仍已落 ai_task_events），由客户端重连 + since 补取兜底，
 *   保证断连期间事件不丢；可用性优先，事件通道故障不阻断任务写入。
 *
 * 装配（T6.1）：`NODE_ENV=test` 不注入 Redis → 纯进程内（测试环境零变化）；生产注入 Redis。
 */
@Injectable()
export class AiTaskEventBus implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(AiTaskEventBus.name);
  private readonly emitter = new EventEmitter();
  /** 每任务的 Redis 频道订阅者计数（归零后 UNSUBSCRIBE，避免频道堆积） */
  private readonly subCounts = new Map<string, number>();
  private readonly redisSubscriptions = new Map<string, Redis>();
  /** 已挂 message 回调的订阅连接（幂等去重，支持测试注入连接） */
  private readonly messageHandlers = new Set<Redis>();
  /** 发布连接（普通模式）：短超时 + 不排队，Redis 断开时快速失败并降级 warn，不阻塞任务写入 */
  private readonly publisher: Redis | null;
  /** 订阅连接（subscriber 模式）：自动重连 + 重订阅 */
  private subscriber: Redis | null = null;

  constructor(
    @Optional() @Inject(AI_TASK_EVENT_REDIS) redis?: Redis,
    /** 是否拥有传入连接的生命周期（由模块工厂创建的需要 quit；测试注入的连接由测试关闭） */
    private readonly ownsClient = false
  ) {
    this.publisher = redis ?? null;
  }

  async onModuleInit(): Promise<void> {
    if (this.publisher && this.publisher.status === 'wait') {
      try {
        await this.publisher.connect();
      } catch (error) {
        this.degrade(`connect:${this.describe(error)}`);
      }
    }
  }

  private channel(taskId: string): string {
    return `ai-task:events:${taskId}`;
  }

  private key(taskId: string): string {
    return `task:${taskId}`;
  }

  /** 广播一个任务事件给该任务的所有订阅者（本地 + Redis 跨实例） */
  publish(taskId: string, event: AiTaskEvent): void {
    // 1. 本地进程内广播（单实例语义，行为与改造前一致）
    this.emitter.emit(this.key(taskId), event);
    // 2. Redis Pub/Sub 外置通道：多实例下其他实例的订阅者据此收到
    if (this.publisher) {
      this.publisher
        .publish(this.channel(taskId), JSON.stringify(event))
        .catch((error: unknown) => this.degrade(`publish:${this.describe(error)}`));
    }
  }

  /** 订阅某任务的事件（本地注册 + Redis 频道订阅；同一 listener 重复订阅只注册一次） */
  subscribe(taskId: string, listener: (event: AiTaskEvent) => void): void {
    this.emitter.on(this.key(taskId), listener);
    if (this.publisher) this.ensureRedisSubscription(taskId);
  }

  /** 取消订阅（本地注销 + Redis 频道引用计数递减） */
  unsubscribe(taskId: string, listener: (event: AiTaskEvent) => void): void {
    this.emitter.off(this.key(taskId), listener);
    this.releaseRedisSubscription(taskId);
  }

  async onModuleDestroy(): Promise<void> {
    await this.dispose();
  }

  /** 停止全部 Redis 订阅并释放连接（测试可直接调用） */
  async dispose(): Promise<void> {
    for (const [taskId, sub] of this.redisSubscriptions) {
      try {
        await sub.unsubscribe(this.channel(taskId));
      } catch {
        // 连接已断开时忽略
      }
    }
    this.redisSubscriptions.clear();
    this.subCounts.clear();
    if (this.subscriber) {
      try {
        await this.subscriber.quit();
      } catch {
        // 已断开忽略
      }
      this.subscriber = null;
    }
    if (this.publisher && this.ownsClient) {
      try {
        await this.publisher.quit();
      } catch {
        // 已断开忽略
      }
    }
  }

  // ───────────────────────────── Redis 订阅管理 ─────────────────────────────

  private ensureRedisSubscription(taskId: string): void {
    if (this.redisSubscriptions.has(taskId)) {
      this.subCounts.set(taskId, (this.subCounts.get(taskId) ?? 0) + 1);
      return;
    }
    this.subCounts.set(taskId, 1);
    if (!this.subscriber) this.subscriber = this.createSubscriber();
    const sub = this.subscriber;
    this.redisSubscriptions.set(taskId, sub);
    // 确保订阅端的 message 回调已挂（自建连接由 createSubscriber 挂；测试注入的连接需幂等补挂）
    this.attachMessageHandler(sub);
    // 订阅连接为「自动连接 + 离线队列」：创建即建连，SUBSCRIBE 在 ready 前排队、握手完成后自动发出；
    // 断线后 ioredis 自动重连并重订阅。失败时清空订阅状态并降级（进程内广播仍可用）。
    sub.subscribe(this.channel(taskId)).catch((error: unknown) => {
      this.redisSubscriptions.delete(taskId);
      this.subCounts.delete(taskId);
      this.degrade(`subscribe:${this.describe(error)}`);
    });
  }

  /** 幂等挂载订阅端的 message 回调（频道含任务 ID；回声由 SSE listener 按 event_seq 去重） */
  private attachMessageHandler(sub: Redis): void {
    if (this.messageHandlers.has(sub)) return;
    this.messageHandlers.add(sub);
    sub.on('message', (channel: string, message: string) => {
      const taskId = channel.slice('ai-task:events:'.length);
      if (!taskId) return;
      let event: AiTaskEvent;
      try {
        event = JSON.parse(message) as AiTaskEvent;
      } catch {
        this.logger.warn(`[ai-task-bus] 非法事件消息（channel=${channel}），已丢弃`);
        return;
      }
      this.emitter.emit(this.key(taskId), event);
    });
  }

  private releaseRedisSubscription(taskId: string): void {
    const count = this.subCounts.get(taskId) ?? 0;
    if (count <= 1) {
      this.subCounts.delete(taskId);
      const sub = this.redisSubscriptions.get(taskId);
      this.redisSubscriptions.delete(taskId);
      if (sub) {
        sub.unsubscribe(this.channel(taskId)).catch(() => undefined);
      }
      return;
    }
    this.subCounts.set(taskId, count - 1);
  }

  private createSubscriber(): Redis {
    const sub = createAiTaskRedis(env.REDIS_URL, { subscriber: true });
    this.attachMessageHandler(sub);
    return sub;
  }

  private degrade(reason: string): void {
    this.logger.warn(
      `[ai-task-bus] Redis 事件通道不可达（${reason}），跨实例推送降级：` +
        '事件仍落 ai_task_events，客户端重连 + since 补取兜底，不丢事件。'
    );
  }

  private describe(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
  }
}

/**
 * ioredis 客户端工厂（AI 任务事件总线专用连接，复用 env.REDIS_URL，不新引组件）。
 * 发布连接：短超时 + 关闭离线队列 + 不自动重连，断开时命令快速失败由总线降级（warn），
 *   不堆积后台重连；任务写入不受事件通道故障影响。
 * 订阅连接：开启离线队列 + 自动重连（指数退避上限 3s），断线重连后自动重订阅频道，
 *   保证多实例下跨实例推送在抖动后恢复。
 */
export function createAiTaskRedis(
  redisUrl: string = env.REDIS_URL,
  options: { subscriber?: boolean } = {}
): Redis {
  // 运行时 require 避免静态导入带来的启动期连接行为（与知识库限流工厂同口径）
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const { Redis } = require('ioredis') as typeof import('ioredis');
  return new Redis(redisUrl, {
    ...(options.subscriber
      ? {
          lazyConnect: false,
          enableOfflineQueue: true,
          maxRetriesPerRequest: null,
          commandTimeout: 0,
          retryStrategy: (times: number) => Math.min(times * 100, 3000)
        }
      : {
          lazyConnect: true,
          enableOfflineQueue: false,
          maxRetriesPerRequest: 1,
          commandTimeout: 500,
          retryStrategy: () => null
        })
  });
}

export const AI_TASK_EVENT_BUS = Symbol('AI_TASK_EVENT_BUS');

// ───────────────────────────── SSE 序列化 ─────────────────────────────

/** SSE 推送事件：type 含传输层包装 snapshot（对齐 contract aiTaskEventTypeSchema） */
export interface SsePushEvent {
  id: string;
  task_id: string;
  event_seq: number;
  type: AiTaskEventType;
  payload: Record<string, unknown>;
  created_at: string;
}

/** 实体 → 契约事件视图（ai_task_events 持久化事件，type 不含 snapshot） */
function toEventView(entity: AiTaskEventEntity): AiTaskEvent {
  return {
    id: entity.id,
    task_id: entity.task_id,
    event_seq: entity.event_seq,
    type: entity.type as AiTaskEvent['type'],
    payload: entity.payload,
    created_at: entity.created_at.toISOString()
  };
}

/**
 * SSE 帧序列化：`event: <type>\nid: <event_seq>\ndata: <json>\n\n`。
 * id 用于 Last-Event-ID 断线重连补取；事件序号不丢序（按写入/查询顺序推送）。
 */
function serializeEvent(event: SsePushEvent): string {
  return `event: ${event.type}\nid: ${event.event_seq}\ndata: ${JSON.stringify(event)}\n\n`;
}

// ───────────────────────────── SSE 连接处理 ─────────────────────────────

@Injectable()
export class AiTaskSseService {
  // M6 T05 观测：SSE 连接计数（进程内），供 /api/v1/ops/metrics 读取；
  // 断连同时打一条结构化日志，便于日志派生指标（首版不做面板）。
  private sseOpen = 0;
  private sseOpened = 0;
  private sseClosed = 0;

  constructor(
    @Inject(DataSource) private readonly dataSource: DataSource,
    @Inject(AI_TASK_EVENT_BUS) private readonly bus: AiTaskEventBus
  ) {}

  /** 进程内 SSE 计数（只读快照） */
  stats(): { open: number; opened: number; closed: number } {
    return { open: this.sseOpen, opened: this.sseOpened, closed: this.sseClosed };
  }

  /**
   * SSE 连接处理（供 controller 调用；A8 接入 GET /works/:workId/ai-tasks/:taskId/events）。
   * 顺序：归属校验 → SSE 头 → snapshot → since 补取 → 实时转发 → 心跳 + 断开清理。
   * @param params.request  原始 HTTP 请求（监听 close）
   * @param params.response 原始 HTTP 响应（直接 write 事件帧）
   * @param params.lastEventId Last-Event-ID 请求头（断线重连）
   * @param params.since       查询参数 since（等价 Last-Event-ID）
   */
  async handleEvents(params: {
    authorId: string;
    workId: string;
    taskId: string;
    request: Request;
    response: Response;
    lastEventId?: string | null;
    since?: number;
  }): Promise<void> {
    const { authorId, workId, taskId, request, response, lastEventId, since } = params;

    // 1. 归属校验（任务 → 章节 → 作品 → 作者；无权限/不存在 → 404）
    const task = await this.assertOwnedTask(authorId, workId, taskId);

    // 2. SSE 响应头（no-cache + keep-alive + 关闭代理缓冲）
    response.setHeader('Content-Type', 'text/event-stream');
    response.setHeader('Cache-Control', 'no-cache, no-transform');
    response.setHeader('Connection', 'keep-alive');
    response.setHeader('X-Accel-Buffering', 'no');
    response.flushHeaders();

    // 3. 先推 snapshot（当前任务状态；SSE 只推送不承载状态，snapshot 提供连接时状态基线）
    const snapshot: SsePushEvent = {
      id: `snapshot-${task.id}`,
      task_id: task.id,
      event_seq: task.event_seq,
      type: 'snapshot',
      payload: {
        status: task.status,
        event_seq: task.event_seq,
        result_revision_set_id: task.result_revision_set_id,
        error: task.error,
        attempts: task.attempts,
        tool: task.tool
      },
      created_at: task.updated_at.toISOString()
    };
    response.write(serializeEvent(snapshot));

    // 4. since 补取：仅当客户端显式提供游标（Last-Event-ID 头 / since 查询参数）才补取历史。
    //    首次连接无游标时不补取（snapshot 已给状态基线，避免把任务创建以来的过程性事件重复推送）。
    //    游标 = max(Last-Event-ID, since)；仅推送 event_seq > 游标的遗漏事件。
    //    lastSentSeq 记录本连接已推送的最大 event_seq，供实时 listener 去重（总线回声 / 重复订阅）。
    let lastSentSeq = task.event_seq; // snapshot 覆盖到的序号（snapshot.event_seq = task.event_seq）
    const headerCursor = Number(lastEventId ?? 0);
    const queryCursor = Number(since ?? 0);
    const hasHeader = lastEventId != null && String(lastEventId).trim() !== '' && Number.isFinite(headerCursor);
    const hasQuery = since != null && Number.isFinite(queryCursor);
    const hasCursor = hasHeader || hasQuery;
    if (hasCursor) {
      const sinceSeq = Math.max(headerCursor, queryCursor);
      const missed = await this.dataSource.getRepository(AiTaskEventEntity).createQueryBuilder('event')
        .where('event.task_id = :taskId', { taskId })
        .andWhere('event.event_seq > :since', { since: sinceSeq })
        .orderBy('event.event_seq', 'ASC')
        .getMany();
      for (const event of missed) {
        response.write(serializeEvent(toEventView(event)));
        lastSentSeq = Math.max(lastSentSeq, event.event_seq);
      }
    }

    // 5. 订阅事件总线，实时转发新事件（事件序号由 appendEvent 单调递增，不丢序）。
    //    lastSentSeq 去重：同一事件可能经「本地广播 + Redis 回声」各到达一次（本实例发布时），
    //    仅转发 event_seq > lastSentSeq 的事件，保证 since 补取与总线推送并存时不重不漏。
    const listener = (event: AiTaskEvent): void => {
      if (event.event_seq <= lastSentSeq) return;
      lastSentSeq = event.event_seq;
      response.write(serializeEvent(event));
    };
    this.bus.subscribe(taskId, listener);

    // 6. 心跳（15s 注释帧保活）+ 断开清理（清心跳 + 取消订阅）
    this.sseOpen += 1;
    this.sseOpened += 1;
    const connectedAt = Date.now();
    const heartbeat = setInterval(() => {
      response.write(': ping\n\n');
    }, 15_000);
    let cleaned = false;
    const cleanup = (): void => {
      if (cleaned) return;
      cleaned = true;
      clearInterval(heartbeat);
      this.bus.unsubscribe(taskId, listener);
      this.sseOpen = Math.max(0, this.sseOpen - 1);
      this.sseClosed += 1;
      // 结构化日志：sse_disconnect（task/持续时长），日志派生断连率的唯一数据来源
      console.log(`[sse] disconnect task=${taskId} duration_ms=${Date.now() - connectedAt}`);
    };
    request.on('close', cleanup);
  }

  /** 任务归属校验：任务 ∈ 作品 ∈ 作者，否则 404（不联章节，兼容无章节的剧情任务） */
  private async assertOwnedTask(authorId: string, workId: string, taskId: string): Promise<AiTaskEntity> {
    const task = await this.dataSource.getRepository(AiTaskEntity).createQueryBuilder('task')
      .innerJoin(WorkEntity, 'work', 'work.id = task.work_id')
      .where('task.id = :taskId', { taskId })
      .andWhere('task.work_id = :workId', { workId })
      .andWhere('work.author_id = :authorId', { authorId })
      .getOne();
    if (!task) throw new NotFoundException('AI task not found');
    return task;
  }
}
