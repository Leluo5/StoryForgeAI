// W25b 剧情 §2.11–§2.13 三开关默认值与独立性（剧情强化设计-2.8至2.13 §一 / §五–§七）
// 口径：PLOT_ANCHOR_LIFECYCLE / PLOT_DRAFT_TRACE / WORK_BACKUP 默认全部关闭；
// 开启任意一个不影响另外两个（失败可单开关回滚）。
import { afterEach, describe, expect, it, vi } from 'vitest';

const SWITCHES = ['PLOT_ANCHOR_LIFECYCLE', 'PLOT_DRAFT_TRACE', 'WORK_BACKUP'] as const;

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

describe('W25b 灰度开关', () => {
  it('默认三个开关全部关闭', async () => {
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
