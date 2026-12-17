import { describe, expect, it } from 'vitest';
import {
  SELECTION_COST_BY_ACTION,
  SELECTION_COST_LABEL,
  SELECTION_CROSS_BLOCK_MIN_BLOCKS,
  SELECTION_MAX_CLASSIFY_CHARS,
  SELECTION_NAME_THRESHOLD_DEFAULT,
  SELECTION_SEMANTIC_THRESHOLD_DEFAULT,
  SELECTION_THRESHOLDS_DEFAULT,
  selectionCharacterIndexResponseSchema,
  selectionKnowledgeIndexResponseSchema,
  selectionRecommendationSchema,
  selectionThresholdsSchema
} from './selection';

const uuid = () => crypto.randomUUID();

describe('W22 selection contracts', () => {
  it('默认阈值：语义 0.6 / 人名 0.7，大选区阈值 5000 与跨段 3 块为常量', () => {
    expect(SELECTION_SEMANTIC_THRESHOLD_DEFAULT).toBe(0.6);
    expect(SELECTION_NAME_THRESHOLD_DEFAULT).toBe(0.7);
    expect(SELECTION_THRESHOLDS_DEFAULT).toEqual({ semantic: 0.6, name: 0.7 });
    expect(SELECTION_MAX_CLASSIFY_CHARS).toBe(5000);
    expect(SELECTION_CROSS_BLOCK_MIN_BLOCKS).toBe(3);
    expect(selectionThresholdsSchema.parse({ semantic: 0.4, name: 0.9 })).toEqual({ semantic: 0.4, name: 0.9 });
  });

  it('阈值必须在 0–1 之间', () => {
    expect(selectionThresholdsSchema.safeParse({ semantic: 1.2, name: 0.7 }).success).toBe(false);
    expect(selectionThresholdsSchema.safeParse({ semantic: 0.6, name: -0.1 }).success).toBe(false);
  });

  it('耗时标签只暴露短/中/长，不做秒数换算', () => {
    expect(SELECTION_COST_LABEL).toEqual({ short: '短', medium: '中', long: '长' });
    // 口径 4：短＝只读/非 AI 局部替换；中＝单段 AI 与单章检查；长＝跨章/整章/批量
    expect(SELECTION_COST_BY_ACTION.read_only).toBe('short');
    expect(SELECTION_COST_BY_ACTION.local_replace).toBe('short');
    expect(SELECTION_COST_BY_ACTION.single_paragraph_ai).toBe('medium');
    expect(SELECTION_COST_BY_ACTION.single_chapter_consistency).toBe('medium');
    expect(SELECTION_COST_BY_ACTION.cross_chapter_consistency).toBe('long');
    expect(SELECTION_COST_BY_ACTION.whole_chapter_ai).toBe('long');
    expect(SELECTION_COST_BY_ACTION.batch_ai).toBe('long');
  });

  it('角色索引响应：最近出场来自章节（无记录为 null），阈值随响应下发', () => {
    const payload = {
      work_id: uuid(),
      version: '1762800000000',
      thresholds: { semantic: 0.6, name: 0.7 },
      characters: [
        {
          id: uuid(),
          name: '林晚',
          identity: '主角',
          aliases: ['晚晚'],
          last_appearance: { chapter_id: uuid(), chapter_title: '第一章 夜雨', chapter_position: 1 }
        },
        { id: uuid(), name: '贺兰策', identity: null, aliases: [], last_appearance: null }
      ]
    };
    expect(selectionCharacterIndexResponseSchema.parse(payload).characters).toHaveLength(2);
    expect(selectionCharacterIndexResponseSchema.safeParse({ ...payload, version: 1 }).success).toBe(false);
  });

  it('知识索引响应：设定集与其它条目同列（合并索引）', () => {
    const payload = {
      work_id: uuid(),
      version: '1762800000000',
      thresholds: { semantic: 0.6, name: 0.7 },
      entries: [
        { id: uuid(), title: '灵力体系', entry_type: 'setting', tags: ['世界观'], library_scope: 'work' as const },
        { id: uuid(), title: '宗门志', entry_type: 'article', tags: [], library_scope: 'global' as const }
      ]
    };
    const parsed = selectionKnowledgeIndexResponseSchema.parse(payload);
    expect(parsed.entries.map((entry) => entry.entry_type)).toEqual(['setting', 'article']);
  });

  it('语义分类结果：大选区跳过时 type 仍合法、skipped=true', () => {
    expect(
      selectionRecommendationSchema.parse({
        type: 'description',
        confidence: 0,
        character_ids: [],
        knowledge_entry_ids: [],
        passed_threshold: false,
        skipped: true
      }).skipped
    ).toBe(true);
    expect(
      selectionRecommendationSchema.safeParse({
        type: 'unknown',
        confidence: 0,
        character_ids: [],
        knowledge_entry_ids: [],
        passed_threshold: false,
        skipped: false
      }).success
    ).toBe(false);
  });
});
