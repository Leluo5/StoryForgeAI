// ContextPort 作者级固定窗口限流（接口契约 §5.7.1「预览刷取过频」/ 未完成盘点 P0-3）
//
// 口径与选区块（editor/selection-task.service.ts#tryAcquireSelectionRateLimit）一致：
// - Redis 固定窗口：INCR 计数 + 首次命中 EXPIRE 60s；超限返回剩余 TTL 作 retry_after。
// - Redis 不可达 / 命令超时 / 连接异常一律降级放行（可用性优先，不因限流设施故障阻断写作）。
// - key 按作者隔离（knowledge-context:rate:<authorId>），0 = 关闭限流（测试/排障）。
//
// 边界：本模块只做「配额判定 + 429 错误体」，不写库、不读知识库；调用方（KnowledgeContextService）
// 决定何时判定（KNOWLEDGE_INJECTION 关闭的路径不调 ContextPort，自然不消耗配额）。
import { HttpException, HttpStatus, Logger } from '@nestjs/common';
import type Redis from 'ioredis';
import { env } from '../config/env';

/** 限流 Redis 客户端注入 token（由 KnowledgeModule useFactory 提供；不可达时降级放行） */
export const KNOWLEDGE_CONTEXT_RATE_LIMITER = 'KNOWLEDGE_CONTEXT_RATE_LIMITER';

/** 429 业务子码（契约 §5.7.1：作者级刷取过频） */
export const KNOWLEDGE_CONTEXT_RATE_LIMITED = 'KNOWLEDGE_CONTEXT_RATE_LIMITED';

/** 固定窗口秒数（默认 60s；测试可注入更短窗口） */
export const KNOWLEDGE_CONTEXT_RATE_WINDOW_SECONDS = 60;

/** 默认配额：作者 30 次/分钟（env KNOWLEDGE_CONTEXT_RATE_LIMIT_PER_MINUTE 可调） */
export const KNOWLEDGE_CONTEXT_DEFAULT_RATE_LIMIT_PER_MINUTE = 30;

/** Redis key 前缀（与 selection-task:rate: 区分，互不影响） */
export const KNOWLEDGE_CONTEXT_RATE_LIMIT_KEY_PREFIX = 'knowledge-context:rate:';

/**
 * ioredis 客户端工厂：短超时 + 关闭离线队列 + 不自动重连，
 * 保证 Redis 不可达时快速失败而非挂起（供降级路径立即放行）。
 */
export function createKnowledgeContextRateLimiterClient(redisUrl: string): Redis {
  // 运行时 require 避免静态导入带来的启动期连接行为（与选区块工厂同口径）
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const { Redis } = require('ioredis') as typeof import('ioredis');
  return new Redis(redisUrl, {
    enableOfflineQueue: false,
    maxRetriesPerRequest: 0,
    commandTimeout: 150,
    lazyConnect: true,
    retryStrategy: () => null
  });
}

/** 配额解析：非法值回落默认；0 表示关闭（显式关闭优先于默认值） */
export function resolveKnowledgeContextRateLimit(
  raw: number = env.KNOWLEDGE_CONTEXT_RATE_LIMIT_PER_MINUTE
): number {
  if (!Number.isFinite(raw) || raw < 0) return KNOWLEDGE_CONTEXT_DEFAULT_RATE_LIMIT_PER_MINUTE;
  return Math.floor(raw);
}

export interface RateLimitOptions {
  /** 窗口内最大次数；<=0 表示关闭（直接放行） */
  max: number;
  /** 窗口秒数（默认 60） */
  windowSeconds?: number;
  logger?: Logger;
}

/**
 * 固定窗口限流：同作者同窗口内超过 max 次即拒绝。
 * 返回 allowed=false 时 retryAfterSeconds 为窗口剩余秒数（≥1）。
 */
export async function tryAcquireKnowledgeContextRateLimit(
  client: Redis | null,
  authorId: string,
  options: RateLimitOptions
): Promise<{ allowed: boolean; retryAfterSeconds: number }> {
  const { max, windowSeconds = KNOWLEDGE_CONTEXT_RATE_WINDOW_SECONDS, logger } = options;
  if (max <= 0) return { allowed: true, retryAfterSeconds: 0 };
  if (!client) return { allowed: true, retryAfterSeconds: 0 };

  const key = `${KNOWLEDGE_CONTEXT_RATE_LIMIT_KEY_PREFIX}${authorId}`;
  try {
    await client.connect().catch(() => undefined);
    const count = await client.incr(key);
    if (count === 1) await client.expire(key, windowSeconds).catch(() => undefined);
    if (count <= max) return { allowed: true, retryAfterSeconds: 0 };
    const ttl = await client.ttl(key).catch(() => -2);
    return { allowed: false, retryAfterSeconds: ttl > 0 ? ttl : windowSeconds };
  } catch (error) {
    logger?.warn(`ContextPort 限流降级放行：${String((error as Error)?.message ?? error)}`);
    return { allowed: true, retryAfterSeconds: 0 };
  }
}

/**
 * 429 错误体：HTTP envelope 落 `error.code=RATE_LIMITED`，业务子码与配额写在 details
 * （与 knowledge-agent-jobs.service.ts 的 RATE_LIMITED 口径一致）。
 */
export function knowledgeContextRateLimitException(
  retryAfterSeconds: number,
  max: number,
  windowSeconds: number = KNOWLEDGE_CONTEXT_RATE_WINDOW_SECONDS
): HttpException {
  return new HttpException(
    {
      message: '知识上下文请求过于频繁，请稍后再试',
      details: {
        subcode: KNOWLEDGE_CONTEXT_RATE_LIMITED,
        retry_after_seconds: retryAfterSeconds,
        max,
        window_seconds: windowSeconds
      }
    },
    HttpStatus.TOO_MANY_REQUESTS
  );
}

/** 取 429 的 retry_after_seconds（供控制器写 Retry-After 头；非本模块 429 返回 null） */
export function knowledgeContextRetryAfterSeconds(exception: unknown): number | null {
  if (!(exception instanceof HttpException) || exception.getStatus() !== HttpStatus.TOO_MANY_REQUESTS) {
    return null;
  }
  const body = exception.getResponse();
  const record = typeof body === 'object' && body !== null ? (body as Record<string, unknown>) : {};
  const details = record.details;
  if (typeof details !== 'object' || details === null) return null;
  const subcode = (details as Record<string, unknown>).subcode;
  if (subcode !== KNOWLEDGE_CONTEXT_RATE_LIMITED) return null;
  const value = (details as Record<string, unknown>).retry_after_seconds;
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}
