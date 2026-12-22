import { Inject, Injectable, Logger, Optional, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import type Redis from 'ioredis';
import { env } from '../config/env';
import type {
  CharacterGraphChangeEvent,
  CharacterGraphChangeEventType,
  CharacterGraphEventSource
} from '@storyforge/contracts';

// ───────────────────────────── 角色版图变更事件总线（P1-10） ─────────────────────────────
// 依据：docs/01-产品与设计/子图图谱-卷S3-多Agent运行时.md#part-s3-realtime（二、变更事件模型）
// 目标：角色/关系/别名/AI 建图写入后发布 GraphChangeEvent，图 SSE 端点据此推送 diff。
//
// 传输选型（Redis Stream，而非 pub/sub）：
// - pub/sub 只投递在线消息，断线期间的帧永久丢失，无法满足 Last-Event-ID / since_seq 重放；
// - Stream 有界保留（MAXLEN ~ 512 + 7 天 TTL）后可按 seq 重放，超出窗口时端点回 resync 帧
//   让客户端重拉 board，不需要新增事件表（优先无表方案，不改已有迁移）；
// - 每作品一个 Stream + 一个 seq 计数器（INCR），seq 作品内单调递增，天然支持顺序与去重。
//
// 降级：Redis 不可达时 publish 不抛错，退回进程内环形缓冲 + 本地广播（单实例语义），
// 并打一条 warn；重放只能覆盖本进程缓冲，跨实例实时性需 Redis 恢复后重启进程。
// 取舍：可用性优先——事件通道故障不得阻断角色/关系写入。

export const CHARACTER_GRAPH_REDIS = Symbol('CHARACTER_GRAPH_REDIS');

/** 每作品 Stream 保留的最近事件条数（重放窗口） */
export const CHARACTER_GRAPH_STREAM_MAXLEN = 512;
/** Stream / seq 计数器 TTL（7 天，避免冷作品 key 永久驻留） */
export const CHARACTER_GRAPH_STREAM_TTL_SECONDS = 7 * 24 * 60 * 60;
/** 降级时进程内环形缓冲上限（与 Stream 窗口同量级，便于小规模重放） */
export const CHARACTER_GRAPH_LOCAL_BUFFER_LIMIT = 256;
/** SSE 侧 XREAD 阻塞时长；仅影响降级检测与跨实例尾随延迟 */
const TAIL_BLOCK_MS = 1_000;
const TAIL_BATCH = 64;

export interface PublishGraphEventInput {
  workId: string;
  type: CharacterGraphChangeEventType;
  /** node_* / alias_change 必填；edge_upsert = 关系源角色 */
  characterId?: string;
  relationId?: string;
  /** 受影响视图；省略/null = 作品全部视图 */
  viewId?: string | null;
  reason?: string;
  source?: CharacterGraphEventSource;
}

export interface GraphEventReplayResult {
  events: CharacterGraphChangeEvent[];
  currentSeq: number;
  /**
   * 重放窗口失效：游标早于保留窗口（中间事件已被裁剪），或游标越过服务端当前 seq
   * （计数重建 / Stream 过期后旧游标不可信）。端点应发 resync 帧让客户端重拉 board，
   * 而不是继续增量合并。
   */
  truncated: boolean;
}

interface WorkState {
  /** 本进程已知的最大 seq（分配值 / Stream 读取值），降级时作为本地计数基线 */
  lastSeq: number;
  /** 降级重放用的进程内环形缓冲（仅保留最近 N 条） */
  buffer: CharacterGraphChangeEvent[];
  listeners: Set<(event: CharacterGraphChangeEvent) => void>;
  tail: { stopped: boolean } | null;
}

/**
 * ioredis 客户端工厂（图事件专用连接）。
 * 短超时 + 关闭离线队列 + 不自动重连：Redis 不可达时命令快速失败，由总线降级。
 */
export function createCharacterGraphRedis(redisUrl: string): Redis {
  // 运行时 require 避免静态导入带来的启动期连接行为（与知识库限流工厂同口径）
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const { Redis } = require('ioredis') as typeof import('ioredis');
  const client = new Redis(redisUrl, {
    enableOfflineQueue: false,
    maxRetriesPerRequest: 1,
    commandTimeout: 500,
    lazyConnect: true,
    retryStrategy: () => null
  });
  // 未处理的 error 事件会让 Node 进程退出；这里只吞掉，降级由命令失败驱动并打 warn。
  client.on('error', () => undefined);
  return client;
}

function streamKey(workId: string): string {
  return `character-graph:events:${workId}`;
}

function seqKey(workId: string): string {
  return `character-graph:seq:${workId}`;
}

/** XADD 字段数组 → map（ioredis 返回 [k1, v1, k2, v2, ...]） */
function fieldsToRecord(fields: string[]): Record<string, string> {
  const record: Record<string, string> = {};
  for (let index = 0; index + 1 < fields.length; index += 2) {
    record[fields[index]!] = fields[index + 1]!;
  }
  return record;
}

function parseEvent(fields: string[]): CharacterGraphChangeEvent | null {
  const record = fieldsToRecord(fields);
  const seq = Number(record.seq);
  if (!record.event_id || !record.work_id || !record.type || !Number.isInteger(seq) || seq <= 0) {
    return null;
  }
  let payload: CharacterGraphChangeEvent['payload'] = {};
  if (record.payload) {
    try {
      const parsed = JSON.parse(record.payload) as unknown;
      if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
        payload = parsed as CharacterGraphChangeEvent['payload'];
      }
    } catch {
      return null;
    }
  }
  return {
    event_id: record.event_id,
    seq,
    work_id: record.work_id,
    view_id: record.view_id ? record.view_id : null,
    type: record.type as CharacterGraphChangeEvent['type'],
    payload,
    at: record.at ?? new Date(0).toISOString()
  };
}

/**
 * 角色版图事件总线。
 * - publish：串行化（同作品按调用顺序分配 seq / 写入 Stream），Redis 失败自动降级；
 * - subscribe：订阅本作品事件（SSE 端每个连接一个 listener），触发 Stream 尾随；
 * - replay：按 seq 重放保留窗口内事件，并给出当前 seq 与窗口是否失效。
 */
@Injectable()
export class CharacterGraphEventBus implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(CharacterGraphEventBus.name);
  private readonly states = new Map<string, WorkState>();
  /** 同作品 publish 串行链：保证 seq 分配与写入顺序一致 */
  private readonly chains = new Map<string, Promise<unknown>>();
  private degraded = false;
  private degradedLogged = false;

  constructor(
    @Optional() @Inject(CHARACTER_GRAPH_REDIS) private readonly redis: Redis | null = null,
    /** 是否拥有客户端生命周期（由模块工厂创建的连接需要 quit；测试注入的连接由测试关闭） */
    private readonly ownsClient = false
  ) {}

  async onModuleInit(): Promise<void> {
    if (!this.redis) {
      this.degrade('no_redis_client');
      return;
    }
    if (this.redis.status === 'wait') {
      try {
        await this.redis.connect();
      } catch (error) {
        this.degrade(`connect_failed:${this.describe(error)}`);
      }
    }
  }

  async onModuleDestroy(): Promise<void> {
    await this.dispose();
  }

  /** 停止全部尾随并释放自有连接（测试可直接调用） */
  async dispose(): Promise<void> {
    for (const [workId, state] of this.states) {
      if (state.tail) state.tail.stopped = true;
      this.stopTail(workId);
    }
    this.states.clear();
    this.chains.clear();
    if (this.redis && this.ownsClient) {
      try {
        await this.redis.quit();
      } catch {
        // 连接已断开时 quit 会抛错，忽略即可
      }
    }
  }

  /** 是否已降级（进程内模式） */
  get isDegraded(): boolean {
    return this.degraded;
  }

  /**
   * 发布一条版图变更事件。
   * 不抛错：Redis 失败时自动降级为进程内广播，返回本地事件（含本地 seq）。
   */
  async publish(input: PublishGraphEventInput): Promise<CharacterGraphChangeEvent> {
    return this.enqueue(input.workId, async () => {
      const state = this.state(input.workId);
      const seq = await this.nextSeq(input.workId, state);
      const event: CharacterGraphChangeEvent = {
        event_id: `${input.workId}:${seq}`,
        seq,
        work_id: input.workId,
        view_id: input.viewId ?? null,
        type: input.type,
        payload: {
          ...(input.characterId ? { character_id: input.characterId } : {}),
          ...(input.relationId ? { relation_id: input.relationId } : {}),
          ...(input.reason ? { reason: input.reason } : {}),
          ...(input.source ? { source: input.source } : {})
        },
        at: new Date().toISOString()
      };
      state.lastSeq = Math.max(state.lastSeq, seq);

      const stored = await this.append(event);
      if (!stored) {
        // 降级：没有 Stream 尾随，直接本地缓冲 + 广播
        this.remember(state, event);
        this.notify(state, event);
      }
      return event;
    });
  }

  /** 订阅某作品事件；返回取消订阅函数（最后一个订阅取消后停止尾随） */
  subscribe(workId: string, listener: (event: CharacterGraphChangeEvent) => void): () => void {
    const state = this.state(workId);
    state.listeners.add(listener);
    this.ensureTail(workId, state);
    return () => {
      state.listeners.delete(listener);
      if (state.listeners.size === 0) this.stopTail(workId);
    };
  }

  /**
   * 重放：读取保留窗口内 seq > sinceSeq 的事件。
   * sinceSeq 为 null/undefined 时只返回当前 seq（首次连接基线，不补历史）；
   * sinceSeq 大于当前 seq 时旧游标不可信，按窗口失效返回 truncated（端点回 resync）。
   */
  async replay(workId: string, sinceSeq?: number | null): Promise<GraphEventReplayResult> {
    const state = this.state(workId);
    let events: CharacterGraphChangeEvent[] = [];
    let readFromRedis = false;

    if (this.redis && !this.degraded) {
      try {
        const entries = (await this.redis.xrange(streamKey(workId), '-', '+')) as Array<
          [string, string[]]
        >;
        events = entries
          .map(([, fields]) => parseEvent(fields))
          .filter((event): event is CharacterGraphChangeEvent => event !== null);
        readFromRedis = true;
      } catch (error) {
        this.degrade(`xrange_failed:${this.describe(error)}`);
      }
    }
    if (!readFromRedis) {
      events = [...state.buffer];
    }

    const lastKnown = events.length > 0 ? events[events.length - 1]!.seq : 0;
    const currentSeq = Math.max(state.lastSeq, lastKnown, await this.readSeqCounter(workId));
    if (currentSeq > state.lastSeq) state.lastSeq = currentSeq;

    if (sinceSeq === null || sinceSeq === undefined) {
      return { events: [], currentSeq, truncated: false };
    }
    // 游标越过服务端当前 seq（计数重建 / Stream 过期 / 换库后的旧游标）：无法判断缺口，
    // 与保留窗口失效同口径处理，交由端点发 resync 让客户端重拉 board。
    const aheadOfSeq = sinceSeq > currentSeq;
    const oldestSeq = events.length > 0 ? events[0]!.seq : null;
    const truncated = aheadOfSeq || (oldestSeq !== null && oldestSeq > sinceSeq + 1);
    return {
      events: truncated ? [] : events.filter((event) => event.seq > sinceSeq),
      currentSeq,
      truncated
    };
  }

  // ───────────────────────────── 内部：seq / Stream ─────────────────────────────

  private state(workId: string): WorkState {
    let state = this.states.get(workId);
    if (!state) {
      state = { lastSeq: 0, buffer: [], listeners: new Set(), tail: null };
      this.states.set(workId, state);
    }
    return state;
  }

  private enqueue<T>(workId: string, task: () => Promise<T>): Promise<T> {
    const previous = this.chains.get(workId) ?? Promise.resolve();
    const next = previous.then(task, task);
    this.chains.set(
      workId,
      next.catch(() => undefined)
    );
    return next;
  }

  private async nextSeq(workId: string, state: WorkState): Promise<number> {
    if (this.redis && !this.degraded) {
      try {
        const allocated = await this.redis.incr(seqKey(workId));
        await this.redis.expire(seqKey(workId), CHARACTER_GRAPH_STREAM_TTL_SECONDS);
        if (Number.isInteger(allocated) && allocated > 0) {
          // 计数器落后于本进程已知 seq（极端：Redis 重放/清库）时顺延，避免 seq 回退
          return Math.max(allocated, state.lastSeq + 1);
        }
      } catch (error) {
        this.degrade(`incr_failed:${this.describe(error)}`);
      }
    }
    return state.lastSeq + 1;
  }

  /** 写入 Redis Stream；返回 false 表示降级 / 写入失败 */
  private async append(event: CharacterGraphChangeEvent): Promise<boolean> {
    if (!this.redis || this.degraded) return false;
    const key = streamKey(event.work_id);
    try {
      await this.redis.xadd(
        key,
        'MAXLEN',
        '~',
        String(CHARACTER_GRAPH_STREAM_MAXLEN),
        '*',
        'event_id',
        event.event_id,
        'seq',
        String(event.seq),
        'work_id',
        event.work_id,
        'view_id',
        event.view_id ?? '',
        'type',
        event.type,
        'payload',
        JSON.stringify(event.payload),
        'at',
        event.at
      );
      await this.redis.expire(key, CHARACTER_GRAPH_STREAM_TTL_SECONDS);
      return true;
    } catch (error) {
      this.degrade(`xadd_failed:${this.describe(error)}`);
      return false;
    }
  }

  private async readSeqCounter(workId: string): Promise<number> {
    if (!this.redis || this.degraded) return 0;
    try {
      const raw = await this.redis.get(seqKey(workId));
      const value = Number(raw ?? 0);
      return Number.isInteger(value) && value > 0 ? value : 0;
    } catch {
      return 0;
    }
  }

  // ───────────────────────────── 内部：本地广播 / 尾随 ─────────────────────────────

  private remember(state: WorkState, event: CharacterGraphChangeEvent): void {
    if (state.buffer.some((item) => item.event_id === event.event_id)) return;
    state.buffer.push(event);
    if (state.buffer.length > CHARACTER_GRAPH_LOCAL_BUFFER_LIMIT) {
      state.buffer.splice(0, state.buffer.length - CHARACTER_GRAPH_LOCAL_BUFFER_LIMIT);
    }
  }

  private notify(state: WorkState, event: CharacterGraphChangeEvent): void {
    for (const listener of [...state.listeners]) {
      try {
        listener(event);
      } catch (error) {
        this.logger.warn(`[character-graph] listener failed: ${this.describe(error)}`);
      }
    }
  }

  /**
   * 单作品 Stream 尾随：从 0-0 读起（有界窗口内全量回读），交给订阅端按 lastSeq 过滤，
   * 因此「重放后 → 订阅前」的窗口不会丢事件；读写均按 Stream 顺序，天然保序。
   */
  private ensureTail(workId: string, state: WorkState): void {
    if (state.tail || !this.redis || this.degraded) return;
    const tail = { stopped: false };
    state.tail = tail;
    void this.runTail(workId, state, tail);
  }

  private stopTail(workId: string): void {
    const state = this.states.get(workId);
    if (!state?.tail) return;
    state.tail.stopped = true;
    state.tail = null;
  }

  private async runTail(workId: string, state: WorkState, tail: { stopped: boolean }): Promise<void> {
    let lastId = '0-0';
    try {
      while (!tail.stopped) {
        const response = (await this.redis!.xread(
          'COUNT',
          TAIL_BATCH,
          'BLOCK',
          TAIL_BLOCK_MS,
          'STREAMS',
          streamKey(workId),
          lastId
        )) as Array<[string, Array<[string, string[]]>]> | null;
        if (!response) continue;
        for (const [, entries] of response) {
          for (const [id, fields] of entries) {
            lastId = id;
            const event = parseEvent(fields);
            if (!event) continue;
            state.lastSeq = Math.max(state.lastSeq, event.seq);
            this.remember(state, event);
            this.notify(state, event);
          }
        }
      }
    } catch (error) {
      this.degrade(`xread_failed:${this.describe(error)}`);
    } finally {
      if (state.tail === tail) state.tail = null;
    }
  }

  private degrade(reason: string): void {
    this.degraded = true;
    if (this.degradedLogged) return;
    this.degradedLogged = true;
    this.logger.warn(
      `[character-graph] Redis 不可达（${reason}），事件通道降级为进程内广播：` +
        '写入不受影响；跨实例实时推送与跨进程重放需恢复 Redis 后重启进程。'
    );
  }

  private describe(error: unknown): string {
    if (error instanceof Error) return error.message;
    return String(error);
  }
}

/** 模块装配：默认从 env.REDIS_URL 建专用连接（测试可绕过工厂直接 new） */
export function createCharacterGraphEventBus(redisUrl: string = env.REDIS_URL): CharacterGraphEventBus {
  return new CharacterGraphEventBus(createCharacterGraphRedis(redisUrl), true);
}
