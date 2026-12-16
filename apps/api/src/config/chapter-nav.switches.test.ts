// W21 T09 章节导航四开关默认值与独立性（章节导航强化设计 §十 回滚）
// 口径：CHAPTER_NAV_AGGREGATE / SEARCH / BATCH / LINKAGE 默认全关；
// 开启任意一个不影响另外三个，失败可单开关回退。
import { afterEach, describe, expect, it, vi } from 'vitest';

const SWITCHES = [
  'CHAPTER_NAV_AGGREGATE',
  'CHAPTER_NAV_SEARCH',
  'CHAPTER_NAV_BATCH',
  'CHAPTER_NAV_LINKAGE'
] as const;
type SwitchKey = (typeof SWITCHES)[number];

async function loadEnv(overrides: Partial<Record<SwitchKey, string>> = {}) {
  vi.resetModules();
  for (const key of SWITCHES) delete process.env[key];
  Object.assign(process.env, overrides);
  const { env } = await import('./env');
  return env;
}

afterEach(() => {
  for (const key of SWITCHES) delete process.env[key];
});

describe('章节导航灰度开关', () => {
  it('默认四个开关全部关闭', async () => {
    const env = await loadEnv();
    for (const key of SWITCHES) expect(env[key]).toBe(false);
  });

  for (const target of SWITCHES) {
    it(`只开启 ${target} 不影响另外三个`, async () => {
      const env = await loadEnv({ [target]: 'true' } as Record<SwitchKey, string>);
      expect(env[target]).toBe(true);
      for (const other of SWITCHES) {
        if (other !== target) expect(env[other]).toBe(false);
      }
    });
  }
});
