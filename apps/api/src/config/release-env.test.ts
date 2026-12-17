// M6 T04 启动必填校验与发布相关开关（设计 02 §二）
// 口径：production 必须显式注入 DATABASE_URL / REDIS_URL，缺失即启动失败；
//       开发/测试保持本地默认值；HOST 默认回环，容器内通过环境变量改 0.0.0.0。
import { afterEach, describe, expect, it, vi } from 'vitest';

const KEYS = [
  'DATABASE_URL',
  'REDIS_URL',
  'HOST',
  'QUEUE_WORKERS_ENABLED',
  'OPS_METRICS_TOKEN',
  'NODE_ENV'
] as const;

async function loadEnv(overrides: Partial<Record<(typeof KEYS)[number], string>> = {}) {
  vi.resetModules();
  for (const key of KEYS) delete process.env[key];
  Object.assign(process.env, overrides);
  return import('./env');
}

afterEach(() => {
  for (const key of KEYS) delete process.env[key];
  process.env.NODE_ENV = 'test';
});

describe('M6 发布环境变量', () => {
  it('production 缺 DATABASE_URL / REDIS_URL → 启动失败并指出缺失项', async () => {
    // 置空而非删除：阻止 dotenv 从本机 .env 回填，保证用例可重复
    await expect(
      loadEnv({ NODE_ENV: 'production', DATABASE_URL: '', REDIS_URL: '' })
    ).rejects.toMatchObject({
      issues: expect.arrayContaining([
        expect.objectContaining({ path: ['DATABASE_URL'] }),
        expect.objectContaining({ path: ['REDIS_URL'] })
      ])
    });
  });

  it('production 显式注入连接串 → 通过', async () => {
    const { env } = await loadEnv({
      NODE_ENV: 'production',
      DATABASE_URL: 'postgresql://u:p@postgres:5432/storyforge',
      REDIS_URL: 'redis://redis:6379'
    });
    expect(env.DATABASE_URL).toBe('postgresql://u:p@postgres:5432/storyforge');
    expect(env.REDIS_URL).toBe('redis://redis:6379');
    expect(env.HOST).toBe('127.0.0.1');
  });

  it('空字符串连接串按未配置处理：开发回落默认、生产报缺失', async () => {
    const dev = await loadEnv({ DATABASE_URL: '', REDIS_URL: '' });
    expect(dev.env.DATABASE_URL).toContain('127.0.0.1:5433/storyforge');
    await expect(
      loadEnv({ NODE_ENV: 'production', DATABASE_URL: '', REDIS_URL: '' })
    ).rejects.toBeDefined();
  });

  it('HOST / QUEUE_WORKERS_ENABLED 可覆盖；worker 拓扑关闭 api 内联消费', async () => {
    const { env } = await loadEnv({
      HOST: '0.0.0.0',
      QUEUE_WORKERS_ENABLED: 'false'
    });
    expect(env.HOST).toBe('0.0.0.0');
    expect(env.QUEUE_WORKERS_ENABLED).toBe(false);

    const inline = await loadEnv();
    expect(inline.env.QUEUE_WORKERS_ENABLED).toBe(true);
  });

  it('OPS_METRICS_TOKEN：未配置为 undefined，短于 16 位启动失败', async () => {
    const { env } = await loadEnv();
    expect(env.OPS_METRICS_TOKEN).toBeUndefined();

    await expect(loadEnv({ OPS_METRICS_TOKEN: 'short' })).rejects.toBeDefined();
    const { env: withToken } = await loadEnv({ OPS_METRICS_TOKEN: '0123456789abcdef' });
    expect(withToken.OPS_METRICS_TOKEN).toBe('0123456789abcdef');
  });
});
