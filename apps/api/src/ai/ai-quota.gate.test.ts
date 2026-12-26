import { HttpException } from '@nestjs/common';
import { describe, expect, it } from 'vitest';
import {
  AI_QUOTA_EXCEEDED,
  assertAuthorQuota,
  aiQuotaRetryAfterSeconds,
  quotaExceeded,
  resolveAuthorQuotaConfig
} from './ai-quota.gate';

const now = new Date('2026-12-26T10:00:00.000Z');

describe('resolveAuthorQuotaConfig', () => {
  it('0 或负数 = 关闭对应维度', () => {
    const config = resolveAuthorQuotaConfig({ AI_DAILY_TOKEN_LIMIT_PER_AUTHOR: 0, AI_TASK_QUEUE_CONCURRENCY_PER_AUTHOR: -1 } as never);
    expect(config.dailyTokenLimit).toBe(0);
    expect(config.concurrencyLimit).toBe(-1);
  });
  it('正数 = 生效', () => {
    const config = resolveAuthorQuotaConfig({ AI_DAILY_TOKEN_LIMIT_PER_AUTHOR: 50000, AI_TASK_QUEUE_CONCURRENCY_PER_AUTHOR: 2 } as never);
    expect(config.dailyTokenLimit).toBe(50000);
    expect(config.concurrencyLimit).toBe(2);
  });
});

describe('assertAuthorQuota', () => {
  it('日用量未达上限 + 并发未达上限 → 放行', () => {
    expect(() => assertAuthorQuota({ dailyTokens: 1000, activeTasks: 1 }, { dailyTokenLimit: 50000, concurrencyLimit: 2 }, now)).not.toThrow();
  });
  it('日用量达上限 → 429 AI_QUOTA_EXCEEDED（dimension=daily_token）', () => {
    let error: unknown;
    try {
      assertAuthorQuota({ dailyTokens: 50000, activeTasks: 1 }, { dailyTokenLimit: 50000, concurrencyLimit: 2 }, now);
    } catch (e) {
      error = e;
    }
    expect(error).toBeInstanceOf(HttpException);
    const http = error as HttpException;
    expect(http.getStatus()).toBe(429);
    const body = http.getResponse() as { code: string; details: { subcode: string; dimension: string; limit: number; used: number; retry_after_seconds: number } };
    expect(body.code).toBe('RATE_LIMITED');
    expect(body.details.subcode).toBe(AI_QUOTA_EXCEEDED);
    expect(body.details.dimension).toBe('daily_token');
    expect(body.details.limit).toBe(50000);
    expect(body.details.used).toBe(50000);
    expect(body.details.retry_after_seconds).toBeGreaterThan(0);
  });
  it('并发达上限 → 429 AI_QUOTA_EXCEEDED（dimension=concurrency，retry_after=60）', () => {
    let error: unknown;
    try {
      assertAuthorQuota({ dailyTokens: 100, activeTasks: 2 }, { dailyTokenLimit: 50000, concurrencyLimit: 2 }, now);
    } catch (e) {
      error = e;
    }
    const http = error as HttpException;
    expect(http.getStatus()).toBe(429);
    const body = http.getResponse() as { details: { subcode: string; dimension: string; retry_after_seconds: number } };
    expect(body.details.subcode).toBe(AI_QUOTA_EXCEEDED);
    expect(body.details.dimension).toBe('concurrency');
    expect(body.details.retry_after_seconds).toBe(60);
  });
  it('dailyTokenLimit<=0 时忽略日用量维度', () => {
    expect(() => assertAuthorQuota({ dailyTokens: 999999, activeTasks: 0 }, { dailyTokenLimit: 0, concurrencyLimit: 2 }, now)).not.toThrow();
  });
  it('concurrencyLimit<=0 时忽略并发维度', () => {
    expect(() => assertAuthorQuota({ dailyTokens: 0, activeTasks: 99 }, { dailyTokenLimit: 50000, concurrencyLimit: 0 }, now)).not.toThrow();
  });
});

describe('quotaExceeded 错误体与 Retry-After', () => {
  it('daily_token 的 retry_after_seconds = 距次日 00:00 UTC 秒数', () => {
    const error = quotaExceeded('daily_token', 100, 100, now);
    const body = error.getResponse() as { details: { retry_after_seconds: number } };
    // 2026-12-26T10:00Z → 次日 00:00Z = 14 小时 = 50400 秒
    expect(body.details.retry_after_seconds).toBe(50400);
  });
  it('aiQuotaRetryAfterSeconds 只识别 AI_QUOTA_EXCEEDED 的 429', () => {
    const error = quotaExceeded('concurrency', 2, 2, now);
    expect(aiQuotaRetryAfterSeconds(error)).toBe(60);
    expect(aiQuotaRetryAfterSeconds(new HttpException('x', 429))).toBeNull();
    expect(aiQuotaRetryAfterSeconds(new HttpException('x', 400))).toBeNull();
  });
});
