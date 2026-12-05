// M3c-5 知识库增强 · T06 标签建议 provider 单测
// 验证口径：02-技术方案 §5.3（长词优先 / 超时 fail-open / 建议 ≤8、候选 ≤3）
// 纯函数级：不连库、不依赖 LLM 凭据（chat 由本文件注入）。
import { describe, expect, it, vi } from 'vitest';
import { SYSTEM_TAG_SEEDS, matchTagsByDictionary } from './tag-dictionary';
import { KnowledgeTagSuggestionProvider } from './tag-suggestion.provider';

const ALL_NAMES = SYSTEM_TAG_SEEDS.map((s) => s.name);

/** 固定时钟，便于超时注入用例推进（不依赖真实等待） */
function freezeClock(ms: number): void {
  vi.useFakeTimers();
  vi.setSystemTime(new Date(ms));
}

function realClock(): void {
  vi.useRealTimers();
}

describe('T06 规则层（matchTagsByDictionary）', () => {
  it('长词优先：同一条目别名以长表面形式命中并记录原因', () => {
    const hits = matchTagsByDictionary('主角带着金手指系统重生归来', { type: 'novel' });
    const byName = new Map(hits.map((h) => [h.name, h]));
    // 长词「金手指系统」先于短词「系统」被匹配到同一 seed，只命中一次
    expect(byName.has('系统')).toBe(true);
    expect(byName.get('系统')?.reason).toContain('金手指系统');
    expect(byName.has('重生')).toBe(true);
  });

  it('基础置信度 0.85，无分类先验时不叠加', () => {
    const hits = matchTagsByDictionary('这一节讲的是伏笔与悬念');
    const foreshadow = hits.find((h) => h.name === '伏笔');
    expect(foreshadow?.confidence).toBeCloseTo(0.85, 10);
  });

  it('按条目 type 叠加分类先验，且置信度不超过 1', () => {
    const hits = matchTagsByDictionary('这是三幕结构', { type: 'technique' });
    const threeAct = hits.find((h) => h.name === '三幕结构');
    // technique 的 craft 先验 0.12：0.85 + 0.12 = 0.97
    expect(threeAct?.confidence).toBeCloseTo(0.97, 10);
    expect(hits.every((h) => h.confidence <= 1)).toBe(true);
  });

  it('剔除已有标签（归一后比较）', () => {
    const hits = matchTagsByDictionary(' 玄幻 与  反转 ', {
      excludeNames: new Set(['反转'])
    });
    expect(hits.map((h) => h.name)).not.toContain('反转');
    expect(hits.map((h) => h.name)).toContain('玄幻');
  });
});

describe('T06 建议 provider（规则 + LLM 合并）', () => {
  it('提示词解析：LLM 输出与规则命中同名时取最大置信度且 source=both', async () => {
    const provider = new KnowledgeTagSuggestionProvider({
      chat: async () =>
        JSON.stringify({
          suggestions: [
            { name: '伏笔', slug_hint: '伏笔', category: 'craft', confidence: 0.7, reason: '模型建议' }
          ],
          new_tag_candidates: []
        })
    });

    const merged = await provider.suggest({
      type: 'technique',
      title: '伏笔怎么写',
      rawContent: '正文只提到伏笔一次',
      allowedTagNames: ALL_NAMES
    });

    const hit = merged.suggestions.find((s) => s.name === '伏笔');
    expect(hit?.source).toBe('both');
    // 规则 0.97 高于模型 0.7 → 取最大置信度
    expect(hit?.confidence).toBeCloseTo(0.97, 10);
    expect(merged.llm_dropped).toBe(false);
  });

  it('提示词解析：可剥 ```json 围栏，且 slug_hint 缺失时回退为 name', async () => {
    const provider = new KnowledgeTagSuggestionProvider({
      chat: async () =>
        '```json\n{"suggestions":[{"name":"治愈","category":"mood","confidence":0.9}],"new_tag_candidates":[]}\n```'
    });

    const merged = await provider.suggest({
      type: 'inspiration',
      rawContent: '无关正文',
      allowedTagNames: ALL_NAMES
    });

    const hit = merged.suggestions.find((s) => s.name === '治愈');
    expect(hit?.slug_hint).toBe('治愈');
    expect(hit?.reason).toBe('模型建议');
    expect(merged.llm_dropped).toBe(false);
  });

  it('非 JSON 或字段缺失 → llm_dropped=true 且仍保留规则命中（fail-open）', async () => {
    const provider = new KnowledgeTagSuggestionProvider({
      chat: async () => '我无法输出结构化结果'
    });

    const merged = await provider.suggest({
      type: 'novel',
      rawContent: '出现玄幻设定与反转情节',
      allowedTagNames: ALL_NAMES
    });

    expect(merged.llm_dropped).toBe(true);
    // novel 分类先验：反转 element 0.08 → 0.93 高于 玄幻 theme 0.05 → 0.90，合并后按置信度降序
    expect(merged.suggestions.map((s) => s.name)).toEqual(['反转', '玄幻']);
    expect(merged.suggestions.every((s) => s.source === 'rule')).toBe(true);
  });

  it('LLM 抛出错误时不中断，降级为仅规则层', async () => {
    const logger = { warn: () => {} };
    const provider = new KnowledgeTagSuggestionProvider({
      chat: async () => {
        throw new Error('upstream 500');
      },
      logger
    });

    const merged = await provider.suggest({
      type: 'novel',
      rawContent: '悬疑推理线索',
      allowedTagNames: ALL_NAMES
    });

    expect(merged.llm_dropped).toBe(true);
    expect(merged.suggestions.some((s) => s.name === '悬疑')).toBe(true);
  });

  it('无 LLM 通道时仅规则层，且 llm_dropped=true', async () => {
    const provider = new KnowledgeTagSuggestionProvider({});
    const merged = await provider.suggest({
      type: 'novel',
      rawContent: '没有任何词表词',
      allowedTagNames: ALL_NAMES
    });
    expect(merged).toEqual({ suggestions: [], new_tag_candidates: [], llm_dropped: true });
  });

  it('合并剔除已有标签，并把非受控词降为新候选', async () => {
    const provider = new KnowledgeTagSuggestionProvider({
      chat: async () =>
        JSON.stringify({
          suggestions: [
            { name: '治愈', category: 'mood', confidence: 0.9, reason: '文本证据' },
            { name: '灵根', category: 'element', confidence: 0.75, reason: '词表无对应项' }
          ],
          new_tag_candidates: [{ name: '灵根', category: 'element', confidence: 0.75, reason: '重复项' }]
        })
    });

    const merged = await provider.suggest({
      type: 'novel',
      title: '雨夜来客',
      rawContent: '已有治愈标签的正文',
      existingTagNames: ['治愈'],
      allowedTagNames: ALL_NAMES
    });

    expect(merged.suggestions).toHaveLength(0);
    expect(merged.new_tag_candidates).toEqual([
      { name: '灵根', category: 'element', confidence: 0.75, reason: '词表无对应项' }
    ]);
  });

  it('建议 ≤8、新候选 ≤3（超出按置信度截断）', async () => {
    const provider = new KnowledgeTagSuggestionProvider({
      chat: async () =>
        JSON.stringify({
          suggestions: ALL_NAMES.map((name, i) => ({
            name,
            category: 'custom',
            confidence: 0.5 + i * 0.01,
            reason: `第 ${i} 条`
          })),
          new_tag_candidates: [0, 1, 2, 3, 4].map((i) => ({
            name: `新词${i}`,
            category: 'custom',
            confidence: 0.6,
            reason: `候选 ${i}`
          }))
        })
    });

    const merged = await provider.suggest({
      type: 'novel',
      rawContent: '无规则命中',
      allowedTagNames: ALL_NAMES
    });

    expect(merged.suggestions.length).toBeLessThanOrEqual(8);
    const confidences = merged.suggestions.map((s) => s.confidence);
    expect(confidences[0]).toBeGreaterThan(confidences[confidences.length - 1] ?? 0);
    expect(merged.new_tag_candidates.length).toBeLessThanOrEqual(3);
  });

  it('LLM 超时（>8 秒）→ fail-open：llm_dropped=true 且保留规则命中', async () => {
    freezeClock(1_700_000_000_000);
    try {
      let resolved = false;
      const provider = new KnowledgeTagSuggestionProvider({
        chat: () =>
          new Promise<string>((resolve) => setTimeout(() => {
            resolved = true;
            resolve('{}');
          }, 15_000))
      });

      const task = provider.suggest({
        type: 'novel',
        rawContent: '正文命中伏笔',
        allowedTagNames: ALL_NAMES
      });

      // 推进到 8 秒超时点：chat 仍在等 15 秒，超时先触发
      vi.advanceTimersByTime(8_000);

      const merged = await task;
      expect(merged.llm_dropped).toBe(true);
      expect(merged.suggestions.map((s) => s.name)).toEqual(['伏笔']);
      // 超时点尚未到 chat 的 15 秒，fail-open 未等待真实响应
      expect(resolved).toBe(false);
    } finally {
      realClock();
    }
  });
});