// ContextPort 作者级限流单测（P0-3）：固定窗口、按作者隔离、Retry-After、0 关闭、Redis 降级
// 依据：接口契约 §5.7.1（429 刷取过频）与未完成盘点 P0-3
import { describe, expect, it, vi } from 'vitest';
import { HttpException } from '@nestjs/common';
import type Redis from 'ioredis';
import {
  KNOWLEDGE_CONTEXT_RATE_LIMITED,
  knowledgeContextRateLimitException,
  knowledgeContextRetryAfterSeconds,
  resolveKnowledgeContextRateLimit,
  tryAcquireKnowledgeContextRateLimit
} from './knowledge-context-rate-limit';

/** 最小 Redis 假实现：只覆盖限流用到的 connect/incr/expire/ttl，时钟可注入 */
class FakeRedis {
  private readonly store = new Map<string, { count: number; expiresAtMs: number }>();
  constructor(private readonly now: () => number) {}

  async connect(): Promise<void> {}

  async incr(key: string): Promise<number> {
    const entry = this.store.get(key);
    if (!entry || entry.expiresAtMs <= this.now()) {
      // 真实 Redis：key 过期即删除，下一次 INCR 从 1 重新计数（TTL 由调用方重设）
      this.store.set(key, { count: 1, expiresAtMs: Number.POSITIVE_INFINITY });
      return 1;
    }
    entry.count += 1;
    return entry.count;
  }

  async expire(key: string, seconds: number): Promise<number> {
    const entry = this.store.get(key);
    if (!entry) return 0;
    entry.expiresAtMs = this.now() + seconds * 1000;
    return 1;
  }

  async ttl(key: string): Promise<number> {
    const entry = this.store.get(key);
    if (!entry) return -2;
    const remaining = Math.ceil((entry.expiresAtMs - this.now()) / 1000);
    return remaining > 0 ? remaining : -2;
  }
}

function makeClient(): { client: Redis; advance: (ms: number) => void } {
  let now = 1_700_000_000_000;
  const fake = new FakeRedis(() => now);
  return {
    client: fake as unknown as Redis,
    advance: (ms: number) => {
      now += ms;
    }
  };
}

describe('tryAcquireKnowledgeContextRateLimit（固定窗口）', () => {
  it('窗口内放行至上限，超限返回剩余窗口秒数；窗口滚动后恢复', async () => {
    const { client, advance } = makeClient();

    expect((await tryAcquireKnowledgeContextRateLimit(client, 'author-a', { max: 2 })).allowed).toBe(true);
    expect((await tryAcquireKnowledgeContextRateLimit(client, 'author-a', { max: 2 })).allowed).toBe(true);

    const denied = await tryAcquireKnowledgeContextRateLimit(client, 'author-a', { max: 2 });
    expect(denied.allowed).toBe(false);
    expect(denied.retryAfterSeconds).toBe(60);

    advance(30_000);
    const stillDenied = await tryAcquireKnowledgeContextRateLimit(client, 'author-a', { max: 2 });
    expect(stillDenied.allowed).toBe(false);
    expect(stillDenied.retryAfterSeconds).toBe(30);

    advance(31_000);
    expect((await tryAcquireKnowledgeContextRateLimit(client, 'author-a', { max: 2 })).allowed).toBe(true);
  });

  it('按作者隔离：一个作者超限不影响另一个作者', async () => {
    const { client } = makeClient();
    expect((await tryAcquireKnowledgeContextRateLimit(client, 'author-a', { max: 1 })).allowed).toBe(true);
    expect((await tryAcquireKnowledgeContextRateLimit(client, 'author-a', { max: 1 })).allowed).toBe(false);
    expect((await tryAcquireKnowledgeContextRateLimit(client, 'author-b', { max: 1 })).allowed).toBe(true);
  });

  it('max=0 关闭限流：不触碰 Redis', async () => {
    const { client } = makeClient();
    const incr = vi.spyOn(client, 'incr');
    for (let i = 0; i < 5; i += 1) {
      expect((await tryAcquireKnowledgeContextRateLimit(client, 'author-a', { max: 0 })).allowed).toBe(true);
    }
    expect(incr).not.toHaveBeenCalled();
  });

  it('无客户端 / Redis 异常一律降级放行', async () => {
    expect((await tryAcquireKnowledgeContextRateLimit(null, 'author-a', { max: 1 })).allowed).toBe(true);

    const broken = {
      connect: async () => undefined,
      incr: async () => {
        throw new Error('redis down');
      }
    } as unknown as Redis;
    const result = await tryAcquireKnowledgeContextRateLimit(broken, 'author-a', { max: 1 });
    expect(result).toEqual({ allowed: true, retryAfterSeconds: 0 });
  });
});

describe('429 错误体与 Retry-After', () => {
  it('携带可读 message 与 subcode/retry_after_seconds/max', () => {
    const error = knowledgeContextRateLimitException(42, 30);
    expect(error.getStatus()).toBe(429);
    const body = error.getResponse() as Record<string, unknown>;
    expect(typeof body.message).toBe('string');
    expect(body.message).toContain('频繁');
    expect(body.details).toMatchObject({
      subcode: KNOWLEDGE_CONTEXT_RATE_LIMITED,
      retry_after_seconds: 42,
      max: 30,
      window_seconds: 60
    });
    expect(knowledgeContextRetryAfterSeconds(error)).toBe(42);
  });

  it('非本模块的 429 / 非 429 不写 Retry-After', () => {
    const other429 = new HttpException(
      { message: '别处限流', details: { subcode: 'RATE_LIMITED' } },
      429
    );
    expect(knowledgeContextRetryAfterSeconds(other429)).toBeNull();
    expect(knowledgeContextRetryAfterSeconds(new Error('boom'))).toBeNull();
  });

  it('配额解析：非法值回落默认，0 保持关闭', () => {
    expect(resolveKnowledgeContextRateLimit(30)).toBe(30);
    expect(resolveKnowledgeContextRateLimit(0)).toBe(0);
    expect(resolveKnowledgeContextRateLimit(Number.NaN)).toBe(30);
    expect(resolveKnowledgeContextRateLimit(-5)).toBe(30);
  });
});
