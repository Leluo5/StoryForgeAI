import { Inject, Injectable, NotFoundException } from '@nestjs/common';
import type { Request, Response } from 'express';
import { DataSource } from 'typeorm';
import type {
  CharacterGraphChangeEvent,
  CharacterGraphEventType
} from '@storyforge/contracts';
import { CharacterViewEntity } from '../database/character-view.entity';
import { WorkEntity } from '../database/work.entity';
import { CharacterGraphEventBus } from './character-graph.events';

// ───────────────────────────── 角色版图 SSE（P1-10） ─────────────────────────────
// 路由：GET /api/v1/works/:workId/character-views/:viewId/events（SessionGuard）
// 帧口径对齐现有 SSE（ai-task / knowledge job / chat-room）：
//   `event: <type>\nid: <seq>\ndata: <json>\n\n` + 15s `: ping` 注释心跳。
// 语义：
// - 先推 snapshot（当前 seq 基线）；snapshot 只承载游标，不承载图数据（图仍由 GET board 读）；
// - 显式游标（Last-Event-ID / since_seq）才补取，游标 = 两者较大值；
// - 保留窗口外的游标回 resync 帧（客户端重拉 board，避免基于缺口做增量合并）；
//   游标大于服务端当前 seq（计数重建后旧游标）同口径回 resync，并把去重基线重置为当前 seq。
// - 长连接无「终态」：断开即由客户端带 Last-Event-ID 重连，服务端不补发已确认 seq。
// - 事件按 seq 升序推送、按 seq 去重（重放与实时可能重叠）。

const HEARTBEAT_INTERVAL_MS = 15_000;

interface GraphSsePushEvent {
  event_id: string;
  seq: number;
  work_id: string;
  view_id: string | null;
  type: CharacterGraphEventType;
  payload: Record<string, unknown>;
  at: string;
}

export function serializeGraphEvent(event: GraphSsePushEvent): string {
  return `event: ${event.type}\nid: ${event.seq}\ndata: ${JSON.stringify(event)}\n\n`;
}

@Injectable()
export class CharacterGraphSseService {
  constructor(
    @Inject(DataSource) private readonly dataSource: DataSource,
    @Inject(CharacterGraphEventBus) private readonly bus: CharacterGraphEventBus
  ) {}

  /**
   * SSE 连接处理。
   * @param params.lastEventId Last-Event-ID 请求头（断线重连游标）
   * @param params.sinceSeq    ?since_seq= 查询参数（与 Last-Event-ID 等价，取较大值）
   */
  async handleEvents(params: {
    authorId: string;
    workId: string;
    viewId: string;
    request: Request;
    response: Response;
    lastEventId?: string | null;
    sinceSeq?: number | null;
  }): Promise<void> {
    const { authorId, workId, viewId, request, response, lastEventId, sinceSeq } = params;

    // 1. 归属校验：视图 ∈ 作品 ∈ 作者；跨作者 / 跨作品一律 404（不泄露存在性）
    const view = await this.assertOwnedView(authorId, workId, viewId);

    // 2. 游标解析：Last-Event-ID 与 since_seq 取较大值；都缺省则不补历史（snapshot 即基线）
    const headerCursor = Number(lastEventId ?? Number.NaN);
    const hasHeader =
      lastEventId !== null &&
      lastEventId !== undefined &&
      String(lastEventId).trim() !== '' &&
      Number.isFinite(headerCursor) &&
      headerCursor >= 0;
    const hasQuery = sinceSeq !== null && sinceSeq !== undefined && Number.isFinite(sinceSeq) && sinceSeq >= 0;
    const cursor = hasHeader || hasQuery
      ? Math.max(hasHeader ? headerCursor : 0, hasQuery ? (sinceSeq as number) : 0)
      : null;

    // 3. SSE 响应头（no-cache + keep-alive + 关闭代理缓冲）
    response.setHeader('Content-Type', 'text/event-stream');
    response.setHeader('Cache-Control', 'no-cache, no-transform');
    response.setHeader('Connection', 'keep-alive');
    response.setHeader('X-Accel-Buffering', 'no');
    response.flushHeaders();

    // 4. 先订阅再重放：重放期间的实时事件先入队，避免「重放后 → 订阅前」丢帧；
    //    最终统一按 seq 升序、按 lastDelivered 去重写出。
    let ready = false;
    let lastDelivered = cursor ?? 0;
    const pending: CharacterGraphChangeEvent[] = [];
    const writeEvent = (event: CharacterGraphChangeEvent): void => {
      if (!matchesView(event, viewId)) return;
      if (event.seq <= lastDelivered) return;
      lastDelivered = event.seq;
      response.write(serializeGraphEvent(event));
    };
    const listener = (event: CharacterGraphChangeEvent): void => {
      if (!matchesView(event, viewId)) return;
      if (!ready) {
        pending.push(event);
        return;
      }
      writeEvent(event);
    };
    const unsubscribe = this.bus.subscribe(workId, listener);

    // 5. snapshot（连接基线：当前 seq；图数据仍由 GET board 提供）
    const replay = await this.bus.replay(workId, cursor);
    response.write(
      serializeGraphEvent({
        event_id: `snapshot:${view.id}:${replay.currentSeq}`,
        seq: replay.currentSeq,
        work_id: workId,
        view_id: view.id,
        type: 'snapshot',
        payload: {},
        at: new Date().toISOString()
      })
    );

    // 6. 补取 / 窗口失效
    if (cursor !== null) {
      if (replay.truncated) {
        // 保留窗口已裁剪中间事件（或游标越过当前 seq）：显式要求客户端重拉 board，
        // 不基于缺口做增量合并。
        response.write(
          serializeGraphEvent({
            event_id: `resync:${view.id}:${replay.currentSeq}`,
            seq: replay.currentSeq,
            work_id: workId,
            view_id: view.id,
            type: 'resync',
            payload: { reason: 'replay_window_exceeded' },
            at: new Date().toISOString()
          })
        );
        // resync 后基线回到当前 seq：游标越界时旧游标大于后续事件 seq，
        // 不重置会把 seq ≤ 旧游标的实时事件当作已送达而静默丢弃。
        lastDelivered = replay.currentSeq;
      } else {
        for (const event of replay.events) writeEvent(event);
      }
    }
    if (replay.currentSeq > lastDelivered) lastDelivered = replay.currentSeq;

    // 7. 排空重放期间入队的实时事件（按 seq 升序；重复 seq 由 writeEvent 丢弃）
    ready = true;
    pending.sort((a, b) => a.seq - b.seq);
    for (const event of pending) writeEvent(event);

    // 8. 心跳（15s 注释帧保活）+ 断开清理（清心跳 + 取消订阅）
    const heartbeat = setInterval(() => {
      response.write(': ping\n\n');
    }, HEARTBEAT_INTERVAL_MS);
    let cleaned = false;
    const cleanup = (): void => {
      if (cleaned) return;
      cleaned = true;
      clearInterval(heartbeat);
      unsubscribe();
    };
    request.on('close', cleanup);
  }

  /** 视图归属校验：视图 ∈ 作品 ∈ 作者；任一不满足 → 404 */
  private async assertOwnedView(authorId: string, workId: string, viewId: string): Promise<CharacterViewEntity> {
    const view = await this.dataSource
      .getRepository(CharacterViewEntity)
      .createQueryBuilder('view')
      .innerJoin(WorkEntity, 'work', 'work.id = view.work_id')
      .where('view.id = :viewId', { viewId })
      .andWhere('view.work_id = :workId', { workId })
      .andWhere('work.author_id = :authorId', { authorId })
      .getOne();
    if (!view) throw new NotFoundException({ code: 'CHARACTER_VIEW_NOT_FOUND', message: '视图不存在' });
    return view;
  }
}

/** 视图过滤：作品级事件（view_id=null）对该作品全部视图生效 */
function matchesView(event: CharacterGraphChangeEvent, viewId: string): boolean {
  return event.view_id === null || event.view_id === viewId;
}
