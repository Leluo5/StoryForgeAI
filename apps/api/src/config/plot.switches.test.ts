// W17 T09 剧情 P1/P2 四开关默认值与独立性（剧情强化设计 §一 约束 / §七 回滚）
// 口径：PLOT_DERIVE_FORK / PLOT_DIFF_MERGE / PLOT_NODE_HEALTH / PLOT_NODE_DRAFT
// 默认全部关闭；开启任意一个不影响另外三个（失败可单开关回滚）。
import { afterEach, describe, expect, it, vi } from 'vitest';

const SWITCHES = [
  'PLOT_DERIVE_FORK',
  'PLOT_DIFF_MERGE',
  'PLOT_NODE_HEALTH',
  'PLOT_NODE_DRAFT'
] as const;

async function loadEnv(overrides: Partial<Record<(typeof SWITCHES)[number], string>> = {}) {
  vi.resetModules();
  for (const key of SWITCHES) delete process.env[key];
  Object.assign(process.env, overrides);
  const { env } = await import('./env');
  return env;
}

afterEach(() => {
  for (const key of SWITCHES) delete process.env[key];
});

describe('剧情灰度开关', () => {
  it('默认四个开关全部关闭', async () => {
    const env = await loadEnv();
    for (const key of SWITCHES) expect(env[key]).toBe(false);
  });

  it('逐个开启只影响自身，其余保持关闭', async () => {
    for (const target of SWITCHES) {
      const env = await loadEnv({ [target]: 'true' });
      for (const key of SWITCHES) {
        expect(env[key]).toBe(key === target);
      }
    }
  });
});
