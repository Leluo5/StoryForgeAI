// M-Ed-6 T10 批注层灰度开关解析（设计 02 §十）
// 口径：ANNOTATION_LAYER 生产默认关、测试默认开；白名单逗号分隔、去空白、空项忽略。
import { afterEach, describe, expect, it, vi } from 'vitest';

const KEYS = [
  'ANNOTATION_LAYER',
  'ANNOTATION_LAYER_AUTHOR_WHITELIST',
  'ANNOTATION_LAYER_WORK_WHITELIST'
] as const;

async function loadEnv(overrides: Partial<Record<(typeof KEYS)[number], string>> = {}, nodeEnv = 'development') {
  vi.resetModules();
  for (const key of KEYS) delete process.env[key];
  process.env.NODE_ENV = nodeEnv;
  Object.assign(process.env, overrides);
  const { env } = await import('./env');
  return env;
}

afterEach(() => {
  for (const key of KEYS) delete process.env[key];
  process.env.NODE_ENV = 'test';
});

describe('批注层灰度开关', () => {
  it('默认值：开发/生产关闭，白名单为空', async () => {
    const env = await loadEnv();
    expect(env.ANNOTATION_LAYER).toBe(false);
    expect(env.ANNOTATION_LAYER_AUTHOR_WHITELIST).toEqual([]);
    expect(env.ANNOTATION_LAYER_WORK_WHITELIST).toEqual([]);
  });

  it('测试环境默认开启（既有端点测试不受影响）', async () => {
    const env = await loadEnv({}, 'test');
    expect(env.ANNOTATION_LAYER).toBe(true);
  });

  it('显式关闭优先于环境默认', async () => {
    const env = await loadEnv({ ANNOTATION_LAYER: 'false' }, 'test');
    expect(env.ANNOTATION_LAYER).toBe(false);
  });

  it('显式开启覆盖生产默认', async () => {
    const env = await loadEnv({ ANNOTATION_LAYER: 'true' });
    expect(env.ANNOTATION_LAYER).toBe(true);
  });

  it('白名单：逗号分隔、去空白、忽略空项', async () => {
    const env = await loadEnv({
      ANNOTATION_LAYER_AUTHOR_WHITELIST: ' a1 , a2 ,, ',
      ANNOTATION_LAYER_WORK_WHITELIST: 'w1'
    });
    expect(env.ANNOTATION_LAYER_AUTHOR_WHITELIST).toEqual(['a1', 'a2']);
    expect(env.ANNOTATION_LAYER_WORK_WHITELIST).toEqual(['w1']);
  });
});
