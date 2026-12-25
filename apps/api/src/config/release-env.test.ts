// M6 T04 启动必填校验与发布相关开关（设计 02 §二）
// 口径：production 必须显式注入 DATABASE_URL / REDIS_URL，缺失即启动失败；
//       开发/测试保持本地默认值；HOST 默认回环，容器内通过环境变量改 0.0.0.0。
// 账号与安全批次 1（T1.1 / D-4=A）：EXPERIENCE_TOKEN_SECRET 与连接串同口径，
//       production 缺失即启动失败，且不再有源码固定字符串兜底。
import { afterEach, describe, expect, it, vi } from 'vitest';

const KEYS = [
  'DATABASE_URL',
  'REDIS_URL',
  'HOST',
  'QUEUE_WORKERS_ENABLED',
  'OPS_METRICS_TOKEN',
  'EXPERIENCE_TOKEN_SECRET',
  'CREDENTIAL_ENCRYPTION_KEY',
  'CREDENTIAL_ENCRYPTION_KEY_VERSION',
  'CREDENTIAL_ENCRYPTION_OLD_KEYS',
  'AUTH_RATE_LIMIT_PER_MINUTE',
  'EXPERIENCE_VERIFY_RATE_LIMIT_PER_MINUTE',
  'AI_TASK_QUEUE_CONCURRENCY',
  'NODE_ENV'
] as const;

const VALID_SECRET = 'experience-token-secret-for-unit-test-32';
const VALID_CREDENTIAL_KEY = 'credential-encryption-key-for-unit-test-32';

// 记录进程启动时的真实环境变量：本文件会清空 / 覆盖这些键来测 default 与失败路径，
// 而 vitest 是 singleFork + isolate:false（模块图跨文件复用），若不还原，后续 e2e 文件
// 会拿到被清空的 DATABASE_URL，AppModule 回落到开发默认库并触发测试库断言失败。
const ORIGINAL_ENV = Object.fromEntries(KEYS.map((key) => [key, process.env[key]])) as Record<
  (typeof KEYS)[number],
  string | undefined
>;

async function loadEnv(overrides: Partial<Record<(typeof KEYS)[number], string>> = {}) {
  vi.resetModules();
  for (const key of KEYS) delete process.env[key];
  Object.assign(process.env, overrides);
  try {
    return await import('./env');
  } finally {
    // 关键：解析失败会让 Vite 模块缓存留下 rejected module，污染同进程后续测试文件的 `import './env'`；
    // 清理变量后重置并重新导入一次干净模块，恢复缓存（失败用例本身仍由调用方断言 rejects）。
    for (const key of KEYS) delete process.env[key];
    process.env.NODE_ENV = 'test';
    vi.resetModules();
    await import('./env');
  }
}

afterEach(() => {
  for (const key of KEYS) {
    const value = ORIGINAL_ENV[key];
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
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
      REDIS_URL: 'redis://redis:6379',
      EXPERIENCE_TOKEN_SECRET: VALID_SECRET,
      CREDENTIAL_ENCRYPTION_KEY: VALID_CREDENTIAL_KEY
    });
    expect(env.DATABASE_URL).toBe('postgresql://u:p@postgres:5432/storyforge');
    expect(env.REDIS_URL).toBe('redis://redis:6379');
    expect(env.HOST).toBe('127.0.0.1');
    expect(env.EXPERIENCE_TOKEN_SECRET).toBe(VALID_SECRET);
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

describe('T1.1 体验令牌密钥治理（D-4=A）', () => {
  const productionBase = {
    NODE_ENV: 'production',
    DATABASE_URL: 'postgresql://u:p@postgres:5432/storyforge',
    REDIS_URL: 'redis://redis:6379',
    CREDENTIAL_ENCRYPTION_KEY: VALID_CREDENTIAL_KEY
  } as const;

  it('production 缺 EXPERIENCE_TOKEN_SECRET → 启动失败且指向该变量', async () => {
    await expect(loadEnv({ ...productionBase, EXPERIENCE_TOKEN_SECRET: '' })).rejects.toMatchObject({
      issues: expect.arrayContaining([
        expect.objectContaining({
          path: ['EXPERIENCE_TOKEN_SECRET'],
          message: expect.stringContaining('EXPERIENCE_TOKEN_SECRET')
        })
      ])
    });
  });

  it('production 配置短于 32 位 → 格式校验失败（不静默接受弱密钥）', async () => {
    await expect(
      loadEnv({ ...productionBase, EXPERIENCE_TOKEN_SECRET: 'too-short-secret' })
    ).rejects.toMatchObject({
      issues: expect.arrayContaining([expect.objectContaining({ path: ['EXPERIENCE_TOKEN_SECRET'] })])
    });
  });

  it('开发/测试允许缺省（由服务层显式降级为进程级随机密钥并告警）', async () => {
    const dev = await loadEnv({ EXPERIENCE_TOKEN_SECRET: '' });
    expect(dev.env.EXPERIENCE_TOKEN_SECRET).toBeUndefined();
    const test = await loadEnv({ NODE_ENV: 'test', EXPERIENCE_TOKEN_SECRET: '' });
    expect(test.env.EXPERIENCE_TOKEN_SECRET).toBeUndefined();
  });
});

describe('T1.2 认证限流配额（0 = 关闭）', () => {
  it('测试环境默认关闭，生产默认 10 次/分钟', async () => {
    const test = await loadEnv({ NODE_ENV: 'test' });
    expect(test.env.AUTH_RATE_LIMIT_PER_MINUTE).toBe(0);
    expect(test.env.EXPERIENCE_VERIFY_RATE_LIMIT_PER_MINUTE).toBe(0);

    const production = await loadEnv({
      NODE_ENV: 'production',
      DATABASE_URL: 'postgresql://u:p@postgres:5432/storyforge',
      REDIS_URL: 'redis://redis:6379',
      EXPERIENCE_TOKEN_SECRET: VALID_SECRET,
      CREDENTIAL_ENCRYPTION_KEY: VALID_CREDENTIAL_KEY
    });
    expect(production.env.AUTH_RATE_LIMIT_PER_MINUTE).toBe(10);
    expect(production.env.EXPERIENCE_VERIFY_RATE_LIMIT_PER_MINUTE).toBe(10);
  });

  it('显式配置覆盖默认值；空字符串按未配置处理', async () => {
    const { env } = await loadEnv({
      NODE_ENV: 'test',
      AUTH_RATE_LIMIT_PER_MINUTE: '3',
      EXPERIENCE_VERIFY_RATE_LIMIT_PER_MINUTE: ''
    });
    expect(env.AUTH_RATE_LIMIT_PER_MINUTE).toBe(3);
    expect(env.EXPERIENCE_VERIFY_RATE_LIMIT_PER_MINUTE).toBe(0);
  });
});

describe('T1.2 站点凭据加密密钥（D-2=B）', () => {
  const productionBase = {
    NODE_ENV: 'production',
    DATABASE_URL: 'postgresql://u:p@postgres:5432/storyforge',
    REDIS_URL: 'redis://redis:6379',
    EXPERIENCE_TOKEN_SECRET: VALID_SECRET
  } as const;

  it('production 缺 CREDENTIAL_ENCRYPTION_KEY → 启动失败且指向该变量（不留明文兜底）', async () => {
    await expect(
      loadEnv({ ...productionBase, CREDENTIAL_ENCRYPTION_KEY: '' })
    ).rejects.toMatchObject({
      issues: expect.arrayContaining([
        expect.objectContaining({
          path: ['CREDENTIAL_ENCRYPTION_KEY'],
          message: expect.stringContaining('CREDENTIAL_ENCRYPTION_KEY')
        })
      ])
    });
  });

  it('短于 32 位 → 格式校验失败（不静默接受弱密钥）', async () => {
    await expect(
      loadEnv({ ...productionBase, CREDENTIAL_ENCRYPTION_KEY: 'too-short-key' })
    ).rejects.toMatchObject({
      issues: expect.arrayContaining([expect.objectContaining({ path: ['CREDENTIAL_ENCRYPTION_KEY'] })])
    });
  });

  it('开发/测试允许缺省（加密关闭，写入保持明文）；版本号默认 v1', async () => {
    const dev = await loadEnv({ CREDENTIAL_ENCRYPTION_KEY: '' });
    expect(dev.env.CREDENTIAL_ENCRYPTION_KEY).toBeUndefined();
    expect(dev.env.CREDENTIAL_ENCRYPTION_KEY_VERSION).toBe('v1');
    const withKey = await loadEnv({
      NODE_ENV: 'test',
      CREDENTIAL_ENCRYPTION_KEY: VALID_CREDENTIAL_KEY,
      CREDENTIAL_ENCRYPTION_KEY_VERSION: 'v2',
      CREDENTIAL_ENCRYPTION_OLD_KEYS: `v1:${VALID_CREDENTIAL_KEY}`
    });
    expect(withKey.env.CREDENTIAL_ENCRYPTION_KEY).toBe(VALID_CREDENTIAL_KEY);
    expect(withKey.env.CREDENTIAL_ENCRYPTION_KEY_VERSION).toBe('v2');
    expect(withKey.env.CREDENTIAL_ENCRYPTION_OLD_KEYS).toBe(`v1:${VALID_CREDENTIAL_KEY}`);
  });

  it('非法版本号（非 vX）启动失败', async () => {
    await expect(
      loadEnv({ NODE_ENV: 'test', CREDENTIAL_ENCRYPTION_KEY_VERSION: '1' })
    ).rejects.toBeDefined();
  });
});

describe('T1.3 AI 任务队列并发上限（env 收口）', () => {
  it('默认 8，空值按未配置处理', async () => {
    expect((await loadEnv()).env.AI_TASK_QUEUE_CONCURRENCY).toBe(8);
    expect((await loadEnv({ AI_TASK_QUEUE_CONCURRENCY: '' })).env.AI_TASK_QUEUE_CONCURRENCY).toBe(8);
  });

  it('显式配置生效', async () => {
    expect((await loadEnv({ AI_TASK_QUEUE_CONCURRENCY: '6' })).env.AI_TASK_QUEUE_CONCURRENCY).toBe(6);
    expect((await loadEnv({ AI_TASK_QUEUE_CONCURRENCY: '1' })).env.AI_TASK_QUEUE_CONCURRENCY).toBe(1);
    expect((await loadEnv({ AI_TASK_QUEUE_CONCURRENCY: '32' })).env.AI_TASK_QUEUE_CONCURRENCY).toBe(32);
  });

  it('越界 / 非数字直接启动失败（不再静默收敛）', async () => {
    await expect(loadEnv({ AI_TASK_QUEUE_CONCURRENCY: '0' })).rejects.toBeDefined();
    await expect(loadEnv({ AI_TASK_QUEUE_CONCURRENCY: '999' })).rejects.toBeDefined();
    await expect(loadEnv({ AI_TASK_QUEUE_CONCURRENCY: 'abc' })).rejects.toBeDefined();
  });
});
