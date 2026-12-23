// T1.2 认证限流（F-04 / F-06）：固定窗口、超限、Redis 不可达降级放行
// 口径：与 knowledge-context-rate-limit 一致（INCR + 首次 EXPIRE + 故障放行），
//      不同点是键可以是多个维度（IP / 账号 / 作品），任一超限即拒绝。
import { HttpException, Logger } from '@nestjs/common';
import type Redis from 'ioredis';
import { describe, expect, it, vi } from 'vitest';
import {
  AUTH_RATE_LIMITED,
  authRateLimitAccountKey,
  authRateLimitException,
  authRateLimitIp,
  authRateLimitKey,
  enforceAuthRateLimit,
  tryAcquireAuthRateLimit
} from './auth-rate-limit';

/** 固定窗口的最小 Redis 替身：只用 INCR / EXPIRE / TTL */
class FakeRedis {
  readonly counts = new Map<string, number>();
  readonly expirations = new Map<string, number>();
  readonly touched: string[] = [];

  constructor(
    private readonly mode: { failOn?: 'connect' | 'incr' } = {},
    private readonly ttlSeconds = 42
  ) {}

  async connect(): Promise<void> {
    if (this.mode.failOn === 'connect') throw new Error('connect ECONNREFUSED');
  }

  async incr(key: string): Promise<number> {
    // 连接失败后真实 ioredis 会在命令上报错（enableOfflineQueue=false），替身同口径
    if (this.mode.failOn) throw new Error(this.mode.failOn === 'connect' ? 'Connection is closed.' : 'incr timeout');
    this.touched.push(key);
    const next = (this.counts.get(key) ?? 0) + 1;
    this.counts.set(key, next);
    return next;
  }

  async expire(key: string, seconds: number): Promise<number> {
    this.expirations.set(key, seconds);
    return 1;
  }

  async ttl(): Promise<number> {
    return this.ttlSeconds;
  }
}

function asRedis(client: FakeRedis): Redis {
  return client as unknown as Redis;
}

describe('tryAcquireAuthRateLimit', () => {
  it('窗口内配额内放行，超限后拒绝并回传剩余 TTL', async () => {
    const client = new FakeRedis({}, 37);
    const keys = [authRateLimitKey('login', 'ip', '127.0.0.1')];

    for (let i = 0; i < 3; i += 1) {
      await expect(tryAcquireAuthRateLimit(asRedis(client), keys, { max: 3 })).resolves.toEqual({
        allowed: true,
        retryAfterSeconds: 0
      });
    }
    expect(client.expirations.get(keys[0]!)).toBe(60);

    await expect(tryAcquireAuthRateLimit(asRedis(client), keys, { max: 3 })).resolves.toEqual({
      allowed: false,
      retryAfterSeconds: 37
    });
  });

  it('多维度键：任一维度超限即拒绝（IP 与账号双键）', async () => {
    const client = new FakeRedis();
    const ipKey = authRateLimitKey('login', 'ip', '10.0.0.9');
    const accountKey = authRateLimitKey('login', 'account', 'author@example.com');
    client.counts.set(accountKey, 5); // 该账号已在窗口内被尝试 5 次

    await expect(
      tryAcquireAuthRateLimit(asRedis(client), [ipKey, accountKey], { max: 5 })
    ).resolves.toMatchObject({ allowed: false });
    // 双键都会被计数（避免仅超限维度被反复探测）
    expect(client.touched).toEqual([ipKey, accountKey]);
  });

  it('max<=0 或客户端缺失：直接放行且不计数', async () => {
    const client = new FakeRedis();
    await expect(tryAcquireAuthRateLimit(asRedis(client), ['k'], { max: 0 })).resolves.toEqual({
      allowed: true,
      retryAfterSeconds: 0
    });
    await expect(tryAcquireAuthRateLimit(null, ['k'], { max: 10 })).resolves.toEqual({
      allowed: true,
      retryAfterSeconds: 0
    });
    expect(client.touched).toEqual([]);
  });

  it('Redis 不可达：降级放行并告警（不阻断登录主链路）', async () => {
    const logger = { warn: vi.fn() } as unknown as Logger;
    const down = new FakeRedis({ failOn: 'connect' });
    await expect(
      tryAcquireAuthRateLimit(asRedis(down), ['k'], { max: 1, logger })
    ).resolves.toEqual({ allowed: true, retryAfterSeconds: 0 });
    expect(logger.warn).toHaveBeenCalledTimes(1);

    const slow = new FakeRedis({ failOn: 'incr' });
    await expect(tryAcquireAuthRateLimit(asRedis(slow), ['k'], { max: 1 })).resolves.toEqual({
      allowed: true,
      retryAfterSeconds: 0
    });
  });

  it('TTL 读取失败时回退为窗口秒数（retry_after 不低于 1s）', async () => {
    const client = new FakeRedis({}, -2);
    client.counts.set('k', 3);
    await expect(tryAcquireAuthRateLimit(asRedis(client), ['k'], { max: 2 })).resolves.toEqual({
      allowed: false,
      retryAfterSeconds: 60
    });
  });
});

describe('enforceAuthRateLimit', () => {
  it('超限时先写 Retry-After 头再抛 429（body 带 subcode 与配额）', async () => {
    const client = new FakeRedis({}, 12);
    client.counts.set('auth:rate:login:ip:127.0.0.1', 2);
    const setHeader = vi.fn();

    const promise = enforceAuthRateLimit(
      asRedis(client),
      { setHeader },
      ['auth:rate:login:ip:127.0.0.1'],
      { max: 2 }
    );

    await expect(promise).rejects.toBeInstanceOf(HttpException);
    const error = (await promise.catch((cause: unknown) => cause)) as HttpException;
    expect(error.getStatus()).toBe(429);
    expect(setHeader).toHaveBeenCalledWith('Retry-After', '12');
    expect(error.getResponse()).toMatchObject({
      message: '请求过于频繁，请稍后再试',
      details: {
        subcode: AUTH_RATE_LIMITED,
        retry_after_seconds: 12,
        max: 2,
        window_seconds: 60
      }
    });
  });

  it('配额内不写头、不抛错', async () => {
    const client = new FakeRedis();
    const setHeader = vi.fn();
    await expect(
      enforceAuthRateLimit(asRedis(client), { setHeader }, ['k'], { max: 5 })
    ).resolves.toBeUndefined();
    expect(setHeader).not.toHaveBeenCalled();
  });
});

describe('键与来源口径', () => {
  it('键格式固定，账号键做小写归一（与 AuthService 查库口径一致）', () => {
    expect(authRateLimitKey('login', 'ip', '127.0.0.1')).toBe('auth:rate:login:ip:127.0.0.1');
    expect(authRateLimitAccountKey('  Author@Example.COM ')).toBe('author@example.com');
  });

  it('IP 取 socket 地址（未开启 trust proxy，不采信 X-Forwarded-For）', () => {
    expect(authRateLimitIp({ ip: '127.0.0.1' })).toBe('127.0.0.1');
    expect(authRateLimitIp({ ip: undefined, socket: { remoteAddress: '10.1.2.3' } })).toBe('10.1.2.3');
    expect(authRateLimitIp({ ip: undefined, socket: undefined })).toBe('unknown');
  });

  it('429 异常体与知识库限流同构', () => {
    const error = authRateLimitException(9, 10);
    expect(error.getStatus()).toBe(429);
    expect(error.getResponse()).toMatchObject({
      details: { subcode: AUTH_RATE_LIMITED, retry_after_seconds: 9, max: 10 }
    });
  });
});
