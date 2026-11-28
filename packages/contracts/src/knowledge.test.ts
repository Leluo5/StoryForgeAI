import { describe, expect, it } from 'vitest';
import {
  KNOWLEDGE_ENTRY_TYPES,
  knowledgeDetectTypeResponseSchema,
  knowledgeEntryTypeSchema,
  knowledgeOriginSchema,
  knowledgeSearchQuerySchema,
  knowledgeStructuredSchema,
  knowledgeTypeConfidenceSchema,
  knowledgeTypeSourceSchema
} from './knowledge';

// R01：11 类契约扩展（06-设计更新 §2.1 / §3 / §4 / §5.4）
describe('knowledge contracts', () => {
  it('entry_type 覆盖 11 类且顺序与 06-设计更新 §2.1 一致', () => {
    expect(KNOWLEDGE_ENTRY_TYPES).toEqual([
      'article',
      'paper',
      'novel',
      'inspiration',
      'setting',
      'character',
      'plot_template',
      'reference_work',
      'technique',
      'reader_feedback',
      'timeline'
    ]);
    for (const type of KNOWLEDGE_ENTRY_TYPES) {
      expect(knowledgeEntryTypeSchema.parse(type)).toBe(type);
    }
  });

  it('拒绝 11 类之外的类型', () => {
    expect(() => knowledgeEntryTypeSchema.parse('outline')).toThrow();
    expect(() => knowledgeEntryTypeSchema.parse('unknown')).toThrow();
  });

  it('type_source 三态、type_confidence 0–1', () => {
    for (const source of ['auto', 'manual', 'user_override']) {
      expect(knowledgeTypeSourceSchema.parse(source)).toBe(source);
    }
    expect(() => knowledgeTypeSourceSchema.parse('auto2')).toThrow();
    expect(knowledgeTypeConfidenceSchema.parse(0.5)).toBe(0.5);
    expect(knowledgeTypeConfidenceSchema.parse(0)).toBe(0);
    expect(knowledgeTypeConfidenceSchema.parse(1)).toBe(1);
    expect(() => knowledgeTypeConfidenceSchema.parse(-0.1)).toThrow();
    expect(() => knowledgeTypeConfidenceSchema.parse(1.1)).toThrow();
  });

  it('origin 补齐 coze_import', () => {
    for (const origin of ['manual', 'upload', 'markdown_import', 'backup', 'ref_copy', 'coze_import']) {
      expect(knowledgeOriginSchema.parse(origin)).toBe(origin);
    }
    expect(() => knowledgeOriginSchema.parse('legacy')).toThrow();
  });

  it('detect_type 响应 confidence 为 0–1 数值', () => {
    const parsed = knowledgeDetectTypeResponseSchema.parse({
      type: 'character',
      confidence: 0.78,
      reasons: ['检测到角色档案结构'],
      warnings: []
    });
    expect(parsed.confidence).toBe(0.78);
    expect(() =>
      knowledgeDetectTypeResponseSchema.parse({ type: 'character', confidence: 'high', reasons: [], warnings: [] })
    ).toThrow();
  });

  it('knowledgeStructuredSchema 支持 11 类新结构并拒绝未知 entry_type', () => {
    // article 新结构（paragraphs + key_points 3–8 + summary 100–300 + tag_list）
    expect(
      knowledgeStructuredSchema.parse({
        entry_type: 'article',
        paragraphs: [{ order: 1, content: 'p' }],
        key_points: ['a', 'b', 'c'],
        summary: 's'.repeat(100),
        tag_list: ['t']
      })
    ).toEqual({
      entry_type: 'article',
      paragraphs: [{ order: 1, content: 'p' }],
      key_points: ['a', 'b', 'c'],
      summary: 's'.repeat(100),
      tag_list: ['t']
    });

    // character 新结构（P0）
    expect(
      knowledgeStructuredSchema.parse({
        entry_type: 'character',
        name: '林晚',
        identity: '独立侦探',
        personality: ['冷静', '执拗', '敏感'],
        background: 'b'.repeat(100)
      })
    ).toMatchObject({ entry_type: 'character', name: '林晚' });

    // plot_template 新结构（P0）
    expect(
      knowledgeStructuredSchema.parse({
        entry_type: 'plot_template',
        structure_name: '三幕',
        description: 'desc',
        beats: [{ name: 'setup', order: 1, description: 'd' }]
      })
    ).toMatchObject({ entry_type: 'plot_template', structure_name: '三幕' });

    // reference_work / technique / reader_feedback / timeline（P1/P2）
    expect(
      knowledgeStructuredSchema.parse({
        entry_type: 'reference_work',
        work_title: '三体',
        strengths: ['s'],
        weaknesses: [],
        key_techniques: ['t'],
        takeaways: ['k']
      })
    ).toMatchObject({ entry_type: 'reference_work', work_title: '三体' });

    expect(
      knowledgeStructuredSchema.parse({
        entry_type: 'technique',
        technique_name: '伏笔',
        description: 'desc',
        steps: ['s1'],
        examples: [],
        common_mistakes: []
      })
    ).toMatchObject({ entry_type: 'technique', technique_name: '伏笔' });

    expect(
      knowledgeStructuredSchema.parse({
        entry_type: 'reader_feedback',
        source: '豆瓣',
        positive_points: ['好'],
        negative_points: ['差'],
        action_suggestions: ['改']
      })
    ).toMatchObject({ entry_type: 'reader_feedback', source: '豆瓣' });

    expect(
      knowledgeStructuredSchema.parse({
        entry_type: 'timeline',
        title: '时间线',
        events: [{ date_or_order: '1', event: 'e' }],
        scope: 'story_world'
      })
    ).toMatchObject({ entry_type: 'timeline', title: '时间线' });

    // 未知 entry_type 必须拒绝
    expect(() => knowledgeStructuredSchema.parse({ entry_type: 'legacy', foo: 'bar' })).toThrow();
  });

  it('search query types 数组支持 11 类', () => {
    const parsed = knowledgeSearchQuerySchema.parse({
      scope: 'global',
      types: ['character', 'plot_template', 'timeline']
    });
    expect(parsed.types).toEqual(['character', 'plot_template', 'timeline']);
  });
});

