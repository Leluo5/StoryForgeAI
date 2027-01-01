import { afterEach, describe, expect, it, vi } from 'vitest';

// 07 协作与治理批次 4 T4.2：协作保留期清理六个 env 键的默认值、0 = 关闭、非法值启动失败、空串回落默认。

const KEYS = [
  'COLLAB_AUDIT_RETENTION_DAYS',
  'COLLAB_NOTIFICATION_RETENTION_DAYS',
  'COLLAB_NOTIFICATION_READ_RETENTION_DAYS',
  'COLLAB_VERSION_SNAPSHOT_KEEP',
  'COLLAB_RETENTION_BATCH_SIZE',
  'COLLAB_RETENTION_PER_RUN_LIMIT'
] as const;

type Key = (typeof KEYS)[number];

// 记录进程启动时的真实环境变量并逐用例还原：vitest 是 singleFork + isolate:false（模块图跨文件复用），
// 不还原会让后续测试文件的 `import './env'` 读到被清空 / 覆盖的键。
const ORIGINAL_ENV = Object.fromEntries(KEYS.map((key) => [key, process.env[key]])) as Record<Key, string | undefined>;

async function loadEnv(overrides: Partial<Record<Key, string>> = {}) {
  vi.resetModules();
  for (const key of KEYS) delete process.env[key];
  Object.assign(process.env, overrides);
  try {
    return await import('./env');
  } finally {
    // 解析失败会在 Vite 模块缓存留下 rejected module；清理变量后重置并重新导入一次干净模块恢复缓存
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

describe('协作保留期清理 env 键（07 协作与治理 T4.2）', () => {
  it('默认：审计 365 / 通知 90 / 已读 30 / 每章 50 / 批 5000 / 单次 100000', async () => {
    const { env } = await loadEnv();
    expect(env.COLLAB_AUDIT_RETENTION_DAYS).toBe(365);
    expect(env.COLLAB_NOTIFICATION_RETENTION_DAYS).toBe(90);
    expect(env.COLLAB_NOTIFICATION_READ_RETENTION_DAYS).toBe(30);
    expect(env.COLLAB_VERSION_SNAPSHOT_KEEP).toBe(50);
    expect(env.COLLAB_RETENTION_BATCH_SIZE).toBe(5000);
    expect(env.COLLAB_RETENTION_PER_RUN_LIMIT).toBe(100_000);
  });

  it('空字符串回落默认：`KEY=` 不会被 coerce 成 0 而静默关闭清理', async () => {
    const { env } = await loadEnv(Object.fromEntries(KEYS.map((key) => [key, ''])));
    expect(env.COLLAB_AUDIT_RETENTION_DAYS).toBe(365);
    expect(env.COLLAB_NOTIFICATION_RETENTION_DAYS).toBe(90);
    expect(env.COLLAB_NOTIFICATION_READ_RETENTION_DAYS).toBe(30);
    expect(env.COLLAB_VERSION_SNAPSHOT_KEEP).toBe(50);
    expect(env.COLLAB_RETENTION_BATCH_SIZE).toBe(5000);
    expect(env.COLLAB_RETENTION_PER_RUN_LIMIT).toBe(100_000);
  });

  it('0 合法：保留天数 / 每章保留数 / 单次上限取 0 表示关闭或本次不删；批大小不允许 0', async () => {
    const { env } = await loadEnv({
      COLLAB_AUDIT_RETENTION_DAYS: '0',
      COLLAB_NOTIFICATION_RETENTION_DAYS: '0',
      COLLAB_NOTIFICATION_READ_RETENTION_DAYS: '0',
      COLLAB_VERSION_SNAPSHOT_KEEP: '0',
      COLLAB_RETENTION_PER_RUN_LIMIT: '0'
    });
    expect(env.COLLAB_AUDIT_RETENTION_DAYS).toBe(0);
    expect(env.COLLAB_NOTIFICATION_RETENTION_DAYS).toBe(0);
    expect(env.COLLAB_NOTIFICATION_READ_RETENTION_DAYS).toBe(0);
    expect(env.COLLAB_VERSION_SNAPSHOT_KEEP).toBe(0);
    expect(env.COLLAB_RETENTION_PER_RUN_LIMIT).toBe(0);
    await expect(loadEnv({ COLLAB_RETENTION_BATCH_SIZE: '0' })).rejects.toThrow(/COLLAB_RETENTION_BATCH_SIZE/);
  });

  it('负数 / 小数 / 非数字 → 启动失败并指出键名', async () => {
    const invalid: Array<[Key, string]> = [
      ['COLLAB_AUDIT_RETENTION_DAYS', '-1'],
      ['COLLAB_NOTIFICATION_RETENTION_DAYS', '1.5'],
      ['COLLAB_NOTIFICATION_READ_RETENTION_DAYS', 'thirty'],
      ['COLLAB_VERSION_SNAPSHOT_KEEP', '-5'],
      ['COLLAB_RETENTION_BATCH_SIZE', '1.5'],
      ['COLLAB_RETENTION_PER_RUN_LIMIT', '-1']
    ];
    for (const [key, value] of invalid) {
      await expect(loadEnv({ [key]: value })).rejects.toThrow(new RegExp(key));
    }
  });
});
