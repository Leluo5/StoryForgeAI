// W18 T07 灰度三开关默认值与独立性（知识库强化设计-P1P2 §六 回滚）
// 口径：KNOWLEDGE_MERGE_SUGGESTIONS / KNOWLEDGE_PREVIEW / KNOWLEDGE_WORK_PRIVATE
// 默认全部关闭；开启任意一个不影响另外两个（失败可单开关回滚）。
import { afterEach, describe, expect, it, vi } from 'vitest';

const SWITCHES = ['KNOWLEDGE_MERGE_SUGGESTIONS', 'KNOWLEDGE_PREVIEW', 'KNOWLEDGE_WORK_PRIVATE'] as const;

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

describe('知识库灰度开关', () => {
  it('默认三个开关全部关闭', async () => {
    const env = await loadEnv();
    expect(env.KNOWLEDGE_MERGE_SUGGESTIONS).toBe(false);
    expect(env.KNOWLEDGE_PREVIEW).toBe(false);
    expect(env.KNOWLEDGE_WORK_PRIVATE).toBe(false);
  });

  it('只开启预览不影响生命周期与私有条目', async () => {
    const env = await loadEnv({ KNOWLEDGE_PREVIEW: 'true' });
    expect(env.KNOWLEDGE_PREVIEW).toBe(true);
    expect(env.KNOWLEDGE_MERGE_SUGGESTIONS).toBe(false);
    expect(env.KNOWLEDGE_WORK_PRIVATE).toBe(false);
  });

  it('只开启生命周期不影响预览与私有条目', async () => {
    const env = await loadEnv({ KNOWLEDGE_MERGE_SUGGESTIONS: 'true' });
    expect(env.KNOWLEDGE_MERGE_SUGGESTIONS).toBe(true);
    expect(env.KNOWLEDGE_PREVIEW).toBe(false);
    expect(env.KNOWLEDGE_WORK_PRIVATE).toBe(false);
  });

  it('只开启私有条目不影响预览与生命周期', async () => {
    const env = await loadEnv({ KNOWLEDGE_WORK_PRIVATE: 'true' });
    expect(env.KNOWLEDGE_WORK_PRIVATE).toBe(true);
    expect(env.KNOWLEDGE_PREVIEW).toBe(false);
    expect(env.KNOWLEDGE_MERGE_SUGGESTIONS).toBe(false);
  });
});
