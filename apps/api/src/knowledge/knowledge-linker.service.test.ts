// W28 知识库作者上下文：自动关联相似度阈值按作者生效值（纯单测，不连 DB）
import { describe, expect, it, vi } from 'vitest';
import { KnowledgeLinkerService, tfidfSimilarity } from './knowledge-linker.service';
import { DEFAULT_KNOWLEDGE_LINK_SIMILARITY_THRESHOLD } from '../feature-settings/feature-limits';
import type { KnowledgeLlmProvider } from './knowledge-llm.provider';

function makeLinker() {
  const llm = {
    enrichInspiration: vi.fn(async (context: { rawContent: string }) => ({
      enriched_text: context.rawContent,
      related_ids: []
    }))
  } as unknown as KnowledgeLlmProvider;
  return { linker: new KnowledgeLinkerService(llm), llm };
}

const RAW = '甲乙丙丁戊';
const ENTRIES = [
  { id: 'e-1', raw_content: '甲乙丙' }, // 相似度 0.6
  { id: 'e-2', raw_content: '子丑寅卯辰' } // 相似度 0
];

describe('KnowledgeLinkerService · 自动关联相似度', () => {
  it('无作者上下文 → 默认 0.15，弱相关条目仍被关联', async () => {
    const { linker } = makeLinker();
    expect(DEFAULT_KNOWLEDGE_LINK_SIMILARITY_THRESHOLD).toBe(0.15);
    expect(tfidfSimilarity(RAW, ENTRIES[0]!.raw_content)).toBeGreaterThan(0.15);

    const linked = await linker.linkInspiration(RAW, ENTRIES);

    expect(linked.related_ids).toEqual(['e-1']);
  });

  it('作者提高相似度阈值 → 低于阈值的弱相关不再关联', async () => {
    const { linker } = makeLinker();

    const linked = await linker.linkInspiration(RAW, ENTRIES, 0.8);

    expect(linked.related_ids).toEqual([]);
  });

  it('作者降低相似度阈值 → 原本不达标的条目被关联', async () => {
    const { linker } = makeLinker();
    const entries = [...ENTRIES, { id: 'e-3', raw_content: '甲乙' }]; // 相似度 0.4

    expect((await linker.linkInspiration(RAW, entries, 0.5)).related_ids).toEqual(['e-1']);
    expect((await linker.linkInspiration(RAW, entries, 0.3)).related_ids).toEqual(['e-1', 'e-3']);
  });
});
