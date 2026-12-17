// W18 T01 合并建议相似度纯函数测试（知识库强化设计-P1P2 §2.1）
import { describe, expect, it } from 'vitest';
import {
  buildMergeSuggestions,
  mergeComparableText,
  normalizeMergeTitle,
  textSimilarity,
  type MergeEntryInput
} from './merge-similarity';

const base = new Date('2026-12-01T00:00:00.000Z');
const later = new Date('2026-12-02T00:00:00.000Z');

function entry(overrides: Partial<MergeEntryInput> & Pick<MergeEntryInput, 'id' | 'title'>): MergeEntryInput {
  return {
    entry_type: 'article',
    structured: null,
    original_text: '',
    created_at: base,
    ...overrides
  };
}

const LONG_SUMMARY = '这是一段用于相似度比较的摘要，覆盖人物动机、冲突升级与结局收束，长度足够形成稳定的字符二元组重叠。';

describe('normalizeMergeTitle / textSimilarity', () => {
  it('标题归一去掉书名号、空白与标点并小写', () => {
    expect(normalizeMergeTitle('《雪中 悍刀行》')).toBe('雪中悍刀行');
    expect(normalizeMergeTitle('Hello, World!')).toBe('helloworld');
  });

  it('归一后相同返回 1，空值返回 0', () => {
    expect(textSimilarity('《雪中悍刀行》', '雪中悍刀行')).toBe(1);
    expect(textSimilarity('', '任意')).toBe(0);
    expect(textSimilarity('单', '单')).toBe(1);
  });

  it('近似摘要相似度可达阈值（≥0.85），无关文本远低于阈值', () => {
    const near = `${LONG_SUMMARY}补充一句。`;
    expect(textSimilarity(LONG_SUMMARY, near)).toBeGreaterThanOrEqual(0.85);
    expect(textSimilarity(LONG_SUMMARY, '完全不同的主题，讨论排版与字体选择。')).toBeLessThan(0.85);
  });
});

describe('mergeComparableText', () => {
  it('优先结构化摘要字段，缺失时回退原文', () => {
    expect(
      mergeComparableText(entry({ id: 'a', title: 't', structured: { summary: '结构化摘要' }, original_text: '原文' }))
    ).toBe('结构化摘要');
    expect(mergeComparableText(entry({ id: 'a', title: 't', structured: {}, original_text: '原文' }))).toBe('原文');
  });
});

describe('buildMergeSuggestions', () => {
  it('标题归一相同 → 生成建议，较新为 source、较早为 target', () => {
    const result = buildMergeSuggestions([
      entry({ id: 'new', title: '《雪中悍刀行》', created_at: later }),
      entry({ id: 'old', title: '雪中悍刀行', created_at: base })
    ]);
    expect(result).toEqual([{ source_entry_id: 'new', target_entry_id: 'old', score: 1 }]);
  });

  it('摘要高度相似但标题不同也可命中', () => {
    const result = buildMergeSuggestions([
      entry({ id: 'a', title: '甲文档', structured: { summary: LONG_SUMMARY } }),
      entry({ id: 'b', title: '乙文档', structured: { summary: `${LONG_SUMMARY}补充一句。` } })
    ]);
    expect(result).toHaveLength(1);
    expect(result[0]!.score).toBeGreaterThanOrEqual(0.85);
  });

  it('低于阈值、跨类型、空标题均不生成建议', () => {
    expect(
      buildMergeSuggestions([
        entry({ id: 'a', title: '甲', structured: { summary: LONG_SUMMARY } }),
        entry({ id: 'b', title: '乙', structured: { summary: '完全不同的主题，讨论排版与字体选择。' } })
      ])
    ).toEqual([]);
    expect(
      buildMergeSuggestions([
        entry({ id: 'a', title: '同名' }),
        entry({ id: 'b', title: '同名', entry_type: 'inspiration' })
      ])
    ).toEqual([]);
    expect(buildMergeSuggestions([entry({ id: 'a', title: '' }), entry({ id: 'b', title: '' })])).toEqual([]);
  });

  it('按 score 降序并受 max_suggestions 截断', () => {
    const result = buildMergeSuggestions(
      [
        entry({ id: 'a', title: '同名条目' }),
        entry({ id: 'b', title: '同名条目', created_at: later }),
        entry({ id: 'c', title: '近似条目', structured: { summary: LONG_SUMMARY } }),
        entry({ id: 'd', title: '近似条目二', structured: { summary: `${LONG_SUMMARY}补充一句。` }, created_at: later })
      ],
      { max_suggestions: 2 }
    );
    expect(result).toHaveLength(2);
    expect(result[0]!.score).toBeGreaterThanOrEqual(result[1]!.score);
    expect(result[0]!.score).toBe(1);
  });

  it('重复 id 只算一次，不产生自合并', () => {
    const result = buildMergeSuggestions([
      entry({ id: 'a', title: '同名' }),
      entry({ id: 'a', title: '同名' })
    ]);
    expect(result).toEqual([]);
  });
});
