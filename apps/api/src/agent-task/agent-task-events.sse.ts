import { Inject, Injectable, type OnModuleDestroy } from '@nestjs/common';
import type { Request, Response } from 'express';
import type { AgentTaskEvent } from '@storyforge/contracts';
import { AgentTaskEventService } from './agent-task-event.service';

/** 轮询间隔：轮次执行写库后由 SSE 推送，客户端断线后按 after 游标补取 */
export const AGENT_TASK_SSE_POLL_MS = 500;
/** 心跳间隔：注释帧保活，避免代理断开空闲连接 */
export const AGENT_TASK_SSE_HEARTBEAT_MS = 15_000;

/** SSE 帧序列化：`event: <type>\nid: <seq>\ndata: <json>\n\n`（id 供 EventSource 重连续传） */
export function serializeAgentTaskEvent(event: AgentTaskEvent): string {
  return `event: ${event.type}\nid: ${event.seq}\ndata: ${JSON.stringify(event)}\n\n`;
}

/**
 * 会话事件 SSE（P4-1）：事件真源是 `agent_task_events`（按 `seq` 单调），
 * 不依赖进程内事件总线，因此多实例与重连都可用 `after` 游标补齐。
 * 先做归属校验（非作者 404 走 Nest 异常链），再升级为 SSE 流并按游标轮询新事件。
 */
@Injectable()
export class AgentTaskEventsSseService implements OnModuleDestroy {
  private readonly cleanups = new Set<() => void>();

  constructor(
    @Inject(AgentTaskEventService) private readonly events: AgentTaskEventService
  ) {}

  onModuleDestroy(): void {
    for (const cleanup of this.cleanups) cleanup();
    this.cleanups.clear();
  }

  async handleEvents(params: {
    authorId: string;
    sessionId: string;
    request: Request;
    response: Response;
    after?: number;
  }): Promise<void> {
    const { authorId, sessionId, request, response } = params;
    let cursor = Math.max(0, Math.floor(params.after ?? 0));

    // 归属校验 + 首批补取必须在升级 SSE 之前完成，404 才能按普通 JSON 错误返回
    const initial = await this.events.listEvents(authorId, sessionId, cursor);

    response.setHeader('Content-Type', 'text/event-stream');
    response.setHeader('Cache-Control', 'no-cache, no-transform');
    response.setHeader('Connection', 'keep-alive');
    response.setHeader('X-Accel-Buffering', 'no');
    response.flushHeaders();

    const write = (event: AgentTaskEvent): void => {
      cursor = Math.max(cursor, event.seq);
      response.write(serializeAgentTaskEvent(event));
    };
    for (const event of initial) write(event);

    let closed = false;
    let polling = false;
    let timer: ReturnType<typeof setInterval> | undefined;
    let heartbeat: ReturnType<typeof setInterval> | undefined;

    const cleanup = (): void => {
      if (closed) return;
      closed = true;
      if (timer) clearInterval(timer);
      if (heartbeat) clearInterval(heartbeat);
      this.cleanups.delete(cleanup);
      try {
        if (!response.writableEnded) response.end();
      } catch {
        // 连接已断开时忽略
      }
    };
    this.cleanups.add(cleanup);
    request.on('close', cleanup);

    const poll = async (): Promise<void> => {
      if (closed || polling) return;
      polling = true;
      try {
        // 一次最多补取一页（500 条）；连续追平后与实时事件汇合
        const events = await this.events.listEvents(authorId, sessionId, cursor);
        if (closed) return;
        for (const event of events) write(event);
      } catch {
        cleanup();
      } finally {
        polling = false;
      }
    };

    if (initial.length > 0) void poll();
    timer = setInterval(() => {
      void poll();
    }, AGENT_TASK_SSE_POLL_MS);
    heartbeat = setInterval(() => {
      if (!closed) response.write(': ping\n\n');
    }, AGENT_TASK_SSE_HEARTBEAT_MS);
  }
}
