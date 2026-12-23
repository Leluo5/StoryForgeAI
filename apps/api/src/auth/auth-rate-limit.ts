// 认证面固定窗口限流（账号与安全规格闭环 批次 1 · T1.2，F-04 / F-06）
//
// 口径与 knowledge-context-rate-limit.ts 一致：
// - Redis 固定窗口：INCR 计数 + 首次命中 EXPIRE 60s；超限返回剩余 TTL 作 retry_after。
// - Redis 不可达 / 命令超时 / 连接异常一律降级放行（可用性优先，不因限流设施故障阻断登录）。
// - 0 = 关闭限流（测试 / 排障），与知识库同口径。
//
// 键口径（D-1=B 单作者内网）：
// - IP 键取 Express `request.ip`。app.setup.ts 未开启 `trust proxy`，因此不采信
//   `X-Forwarded-For`（否则可伪造头绕过限流）；内网直连场景下 socket 地址即真实来源。
// - 登录类端点同时按 IP 与邮箱账号双键计数：同 NAT 多标签页不互相挤占，单账号爆破仍被拦。
// - 访问码 verify 另按「作品 + IP」计数，避免一个热门作品把全站体验入口打成 429。
//
// 多实例 / 部署边界（对外口径见 docs/02-技术与架构/接口契约.md §1.4）：
// - 计数在 Redis，同部署多实例共享同一键空间，配额是全局口径，扩容不放大配额。
// - 固定窗口而非滑动窗口，窗口边界最多 2×max 瞬时通过；多键逐个 INCR 非原子，极端并发允许少量越界。
// - Redis 不可达时退出本函数契约：每个实例各自降级放行，限流整体失效（不是各算一份配额）。
// - 未开启 trust proxy，前置 Nginx 反向代理会让所有访客退化为同一代理 IP（IP 维度变全局单桶），
//   公网多作者部署前必须另行评估取 IP 口径，不能直接沿用当前默认阈值。
import { HttpException, HttpStatus, Logger } from '@nestjs/common';
import type Redis from 'ioredis';
import { env } from '../config/env';

/** 限流 Redis 客户端注入 token（AuthModule 提供；不可达时降级放行） */
export const AUTH_RATE_LIMITER = 'AUTH_RATE_LIMITER';

/** 限流配额配置注入 token（测试可覆盖以验证 429 与降级放行） */
export const AUTH_RATE_LIMIT_CONFIG = 'AUTH_RATE_LIMIT_CONFIG';

/** 429 业务子码（envelope: error.code=RATE_LIMITED，details.subcode 区分来源） */
export const AUTH_RATE_LIMITED = 'AUTH_RATE_LIMITED';

/** 固定窗口秒数 */
export const AUTH_RATE_WINDOW_SECONDS = 60;

/** Redis key 前缀（与 knowledge-context:rate: 区分，互不影响） */
export const AUTH_RATE_LIMIT_KEY_PREFIX = 'auth:rate:';

export interface AuthRateLimitConfig {
  /** login / login-or-register / session / logout 的窗口内最大次数；<=0 关闭 */
  perMinute: number;
  /** 体验访问码 verify 的窗口内最大次数；<=0 关闭 */
  verifyPerMinute: number;
  windowSeconds: number;
}

/** 从 env 装配限流配额（AuthModule 的 provider 工厂调用；测试可覆盖 provider） */
export function createAuthRateLimitConfig(): AuthRateLimitConfig {
  return {
    perMinute: env.AUTH_RATE_LIMIT_PER_MINUTE,
    verifyPerMinute: env.EXPERIENCE_VERIFY_RATE_LIMIT_PER_MINUTE,
    windowSeconds: AUTH_RATE_WINDOW_SECONDS
  };
}

/**
 * ioredis 客户端工厂：短超时 + 关闭离线队列 + 不自动重连，
 * 保证 Redis 不可达时快速失败而非挂起（供降级路径立即放行）。
 */
export function createAuthRateLimiterClient(redisUrl: string): Redis {
  // 运行时 require 避免静态导入带来的启动期连接行为（与知识库 / 选区块工厂同口径）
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

/** 认证限流键：`auth:rate:<scope>:<dimension>:<value>` */
export function authRateLimitKey(scope: string, dimension: string, value: string): string {
  return `${AUTH_RATE_LIMIT_KEY_PREFIX}${scope}:${dimension}:${value}`;
}

export interface AuthRateLimitOptions {
  /** 窗口内最大次数；<=0 表示关闭（直接放行） */
  max: number;
  /** 窗口秒数（默认 60） */
  windowSeconds?: number;
  logger?: Logger;
}

export interface AuthRateLimitDecision {
  allowed: boolean;
  retryAfterSeconds: number;
}

/**
 * 固定窗口限流：给定一组键（IP / 账号 / 作品），任一键超出配额即拒绝。
 * 返回 allowed=false 时 retryAfterSeconds 为该窗口的剩余秒数（≥1）。
 */
export async function tryAcquireAuthRateLimit(
  client: Redis | null,
  keys: string[],
  options: AuthRateLimitOptions
): Promise<AuthRateLimitDecision> {
  const { max, windowSeconds = AUTH_RATE_WINDOW_SECONDS, logger } = options;
  if (max <= 0) return { allowed: true, retryAfterSeconds: 0 };
  if (!client || keys.length === 0) return { allowed: true, retryAfterSeconds: 0 };

  try {
    await client.connect().catch(() => undefined);
    let exceeded = false;
    for (const key of keys) {
      const count = await client.incr(key);
      if (count === 1) await client.expire(key, windowSeconds).catch(() => undefined);
      if (count > max) exceeded = true;
    }
    if (!exceeded) return { allowed: true, retryAfterSeconds: 0 };
    const ttl = await client.ttl(keys[0]!).catch(() => -2);
    return { allowed: false, retryAfterSeconds: ttl > 0 ? ttl : windowSeconds };
  } catch (error) {
    logger?.warn(`认证限流降级放行：${String((error as Error)?.message ?? error)}`);
    return { allowed: true, retryAfterSeconds: 0 };
  }
}

/**
 * 429 错误体：HTTP envelope 落 `error.code=RATE_LIMITED`，业务子码与配额写在 details
 * （与 knowledgeContextRateLimitException 同口径）。
 */
export function authRateLimitException(
  retryAfterSeconds: number,
  max: number,
  windowSeconds: number = AUTH_RATE_WINDOW_SECONDS
): HttpException {
  return new HttpException(
    {
      message: '请求过于频繁，请稍后再试',
      details: {
        subcode: AUTH_RATE_LIMITED,
        retry_after_seconds: retryAfterSeconds,
        max,
        window_seconds: windowSeconds
      }
    },
    HttpStatus.TOO_MANY_REQUESTS
  );
}

/** 限流响应头写入口（只用到 setHeader；控制器传 express Response 即可） */
export interface RetryAfterWriter {
  setHeader(name: string, value: string): unknown;
}

/**
 * 控制器侧统一入口：判定 → 超限时写 `Retry-After` 头并抛 429。
 * 头必须在抛异常前写入：HttpEnvelopeFilter 只改状态码与 body，不会覆盖已写的头。
 */
export async function enforceAuthRateLimit(
  client: Redis | null,
  response: RetryAfterWriter | undefined,
  keys: string[],
  options: AuthRateLimitOptions
): Promise<void> {
  const decision = await tryAcquireAuthRateLimit(client, keys, options);
  if (decision.allowed) return;
  response?.setHeader('Retry-After', String(decision.retryAfterSeconds));
  throw authRateLimitException(decision.retryAfterSeconds, options.max, options.windowSeconds);
}

/**
 * 取限流使用的来源 IP：不采信 `X-Forwarded-For`（未开启 trust proxy，防伪造绕过）。
 * `request.ip` 缺失时回落 socket 地址，再兜底 'unknown'（同键共享配额，宁可收紧）。
 */
export function authRateLimitIp(request: {
  ip?: string | undefined;
  socket?: { remoteAddress?: string | undefined } | undefined;
}): string {
  return request.ip || request.socket?.remoteAddress || 'unknown';
}

/** 登录类端点的账号维度：邮箱归一化（与 AuthService 的查库口径一致） */
export function authRateLimitAccountKey(email: string): string {
  return email.trim().toLowerCase();
}
