import { HttpException, HttpStatus, Inject, Injectable, Optional } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { env } from '../config/env';
import { AiTaskEntity } from '../database/ai-task.entity';

// 06 域批次 5（T5.2）· AI 成本护栏：作者级日用量上限 + 按作者并发上限
// 判定策略（D-1=B，与知识库/鉴权限流同构）：
//   - AI_DAILY_TOKEN_LIMIT_PER_AUTHOR <= 0 → 关闭（不限量）
//   - AI_TASK_QUEUE_CONCURRENCY_PER_AUTHOR <= 0 → 关闭（不限并发）
// 命中时抛 429（HTTP envelope error.code=RATE_LIMITED，业务子码 AI_QUOTA_EXCEEDED，
// details 含 limit / used / remaining / retry_after_seconds），控制器写 Retry-After 头。

/** 429 业务子码（成本护栏：作者级日用量 / 并发超限） */
export const AI_QUOTA_EXCEEDED = 'AI_QUOTA_EXCEEDED';

/** 作者级配额判定所需的统计口径 */
export interface AuthorQuotaSnapshot {
  /** 今日（UTC 日界）已记账 prompt+completion tokens */
  dailyTokens: number;
  /** 当前 queued + running 任务数（作者级并发） */
  activeTasks: number;
}

/** 只读统计端口：便于单测替身注入（不依赖 DataSource/Repository） */
export interface AuthorQuotaStatsPort {
  snapshot(authorId: string): Promise<AuthorQuotaSnapshot>;
}

export interface AuthorQuotaConfig {
  dailyTokenLimit: number;
  concurrencyLimit: number;
}

/** 从 env 读取配额配置（0 或负数 = 关闭该维度） */
export function resolveAuthorQuotaConfig(source: typeof env = env): AuthorQuotaConfig {
  return {
    dailyTokenLimit: Number(source.AI_DAILY_TOKEN_LIMIT_PER_AUTHOR ?? 0),
    concurrencyLimit: Number(source.AI_TASK_QUEUE_CONCURRENCY_PER_AUTHOR ?? 0)
  };
}

@Injectable()
export class AuthorQuotaStatsService implements AuthorQuotaStatsPort {
  constructor(
    @InjectRepository(AiTaskEntity) private readonly repo: Repository<AiTaskEntity>
  ) {}

  async snapshot(authorId: string): Promise<AuthorQuotaSnapshot> {
    const dayStart = new Date();
    dayStart.setUTCHours(0, 0, 0, 0);
    const [daily, active] = await Promise.all([
      this.repo
        .createQueryBuilder('task')
        .select('COALESCE(SUM(task.prompt_tokens + task.completion_tokens), 0)', 'tokens')
        .where('task.created_by = :authorId', { authorId })
        .andWhere('task.created_at >= :dayStart', { dayStart })
        .getRawOne<{ tokens: string }>(),
      this.repo
        .createQueryBuilder('task')
        .select('COUNT(*)', 'count')
        .where('task.created_by = :authorId', { authorId })
        .andWhere('task.status IN (:...statuses)', { statuses: ['queued', 'running'] })
        .getRawOne<{ count: string }>()
    ]);
    return {
      dailyTokens: Number(daily?.tokens ?? 0),
      activeTasks: Number(active?.count ?? 0)
    };
  }
}

/** 配额判定：任一边界超限抛 429（AI_QUOTA_EXCEEDED），否则返回剩余额度快照 */
export function assertAuthorQuota(
  snapshot: AuthorQuotaSnapshot,
  config: AuthorQuotaConfig,
  now: Date = new Date()
): void {
  if (config.dailyTokenLimit > 0 && snapshot.dailyTokens >= config.dailyTokenLimit) {
    throw quotaExceeded('daily_token', config.dailyTokenLimit, snapshot.dailyTokens, now);
  }
  if (config.concurrencyLimit > 0 && snapshot.activeTasks >= config.concurrencyLimit) {
    throw quotaExceeded('concurrency', config.concurrencyLimit, snapshot.activeTasks, now);
  }
}

/** 429 错误体（与知识库/鉴权限流同构：error.code=RATE_LIMITED，details 带子码与配额） */
export function quotaExceeded(
  dimension: 'daily_token' | 'concurrency',
  limit: number,
  used: number,
  now: Date = new Date()
): HttpException {
  // 日界重试：次日 00:00 UTC 起；并发维度：按固定退避建议（1 分钟后重试）
  const retryAfter =
    dimension === 'daily_token' ? secondsUntilUtcDayEnd(now) : 60;
  return new HttpException(
    {
      code: 'RATE_LIMITED',
      message:
        dimension === 'daily_token'
          ? '今日 AI 用量已达作者上限'
          : 'AI 任务并发已达作者上限',
      details: {
        subcode: AI_QUOTA_EXCEEDED,
        dimension,
        limit,
        used,
        remaining: Math.max(0, limit - used),
        retry_after_seconds: retryAfter
      }
    },
    HttpStatus.TOO_MANY_REQUESTS
  );
}

function secondsUntilUtcDayEnd(now: Date): number {
  const next = new Date(now);
  next.setUTCHours(24, 0, 0, 0);
  return Math.max(1, Math.ceil((next.getTime() - now.getTime()) / 1000));
}

/** 取 429 的 retry_after_seconds（供控制器写 Retry-After 头；非成本护栏 429 返回 null） */
export function aiQuotaRetryAfterSeconds(exception: unknown): number | null {
  if (!(exception instanceof HttpException) || exception.getStatus() !== HttpStatus.TOO_MANY_REQUESTS) {
    return null;
  }
  const response = exception.getResponse();
  if (typeof response === 'object' && response !== null) {
    const details = (response as { details?: { subcode?: string; retry_after_seconds?: number } }).details;
    if (details?.subcode === AI_QUOTA_EXCEEDED && typeof details.retry_after_seconds === 'number') {
      return details.retry_after_seconds;
    }
  }
  return null;
}

/**
 * 作者级配额门（可注入）：createTask 前置调用。
 * 0=关闭对应维度；开关未注入时回落 env 直读（单测直接 new 兼容）。
 */
@Injectable()
export class AuthorQuotaGate {
  constructor(
    @Optional() @Inject(AuthorQuotaStatsService) private readonly stats?: AuthorQuotaStatsPort,
    private readonly configProvider: (source: typeof env) => AuthorQuotaConfig = resolveAuthorQuotaConfig
  ) {}

  async assertAllowed(authorId: string, workId?: string): Promise<void> {
    if (!this.stats) return;
    const config = this.configProvider(env);
    if (config.dailyTokenLimit <= 0 && config.concurrencyLimit <= 0) return;
    const snapshot = await this.stats.snapshot(authorId);
    assertAuthorQuota(snapshot, config);
  }
}
