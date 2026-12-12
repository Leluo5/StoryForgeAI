import { describe, expect, it } from 'vitest';
import { novelCharacterSchema } from './knowledge';
import {
  characterPromotionOverridesSchema,
  createCharacterAppearanceRequestSchema,
  createCharacterAppearanceResultSchema,
  promoteNovelCharacterPreviewSchema,
  promoteNovelCharacterRequestSchema,
  promoteNovelCharacterResultSchema
} from './character-promotion';

const ENTRY_ID = '11111111-1111-4111-8111-111111111111';
const NOVEL_ID = '22222222-2222-4222-8222-222222222222';

// RA-4 T05 契约单测：快照回写字段、提升请求/预览/结果、流程 B 出场建档。
describe('novelCharacterSchema · 提升回写字段', () => {
  it('允许可选 linked_character_id / promoted_at（回写 JSON 可解析）', () => {
    const parsed = novelCharacterSchema.parse({
      name: '林远',
      description: '青云城少年',
      relationships: ['苏清：青梅竹马'],
      linked_character_id: ENTRY_ID,
      promoted_at: '2026-12-12T08:00:00.000Z'
    });
    expect(parsed.linked_character_id).toBe(ENTRY_ID);
    expect(parsed.promoted_at).toBe('2026-12-12T08:00:00.000Z');
  });

  it('仍拒绝未知字段（.strict() 不放宽）', () => {
    expect(() =>
      novelCharacterSchema.parse({ name: '林远', description: '', unknown_field: 1 })
    ).toThrow();
  });

  it('linked_character_id 必须是 uuid', () => {
    expect(() =>
      novelCharacterSchema.parse({ name: '林远', description: '', linked_character_id: 'not-uuid' })
    ).toThrow();
  });
});

describe('promoteNovelCharacterRequestSchema', () => {
  it('name / character_index 至少一个，confirm 与 mode 有默认值', () => {
    const parsed = promoteNovelCharacterRequestSchema.parse({ name: '林远' });
    expect(parsed.mode).toBe('create');
    expect(parsed.confirm).toBe(false);
    expect(() => promoteNovelCharacterRequestSchema.parse({})).toThrow();
    expect(promoteNovelCharacterRequestSchema.parse({ character_index: 0 }).character_index).toBe(0);
  });

  it('link_existing / merge 必须提供 existing_character_id', () => {
    expect(() =>
      promoteNovelCharacterRequestSchema.parse({ name: '林远', mode: 'link_existing' })
    ).toThrow();
    expect(() =>
      promoteNovelCharacterRequestSchema.parse({ name: '林远', mode: 'merge' })
    ).toThrow();
    expect(
      promoteNovelCharacterRequestSchema.parse({
        name: '林远',
        mode: 'merge',
        existing_character_id: ENTRY_ID
      }).existing_character_id
    ).toBe(ENTRY_ID);
  });

  it('拒绝未知字段与非法 mode', () => {
    expect(() =>
      promoteNovelCharacterRequestSchema.parse({ name: '林远', foo: 1 })
    ).toThrow();
    expect(() =>
      promoteNovelCharacterRequestSchema.parse({ name: '林远', mode: 'auto' })
    ).toThrow();
  });

  it('overrides 白名单：persona 最多 8 项、拒绝未知字段', () => {
    expect(
      characterPromotionOverridesSchema.parse({
        identity: '少年',
        personality: ['隐忍', '护短', '谨慎']
      }).personality
    ).toHaveLength(3);
    expect(() =>
      characterPromotionOverridesSchema.parse({ personality: Array.from({ length: 9 }, () => 'x') })
    ).toThrow();
    expect(() => characterPromotionOverridesSchema.parse({ arc: '弧光' })).toThrow();
  });
});

describe('提升预览 / 结果响应', () => {
  it('预览包含字段清单、缺失项、候选与当前链接', () => {
    const preview = promoteNovelCharacterPreviewSchema.parse({
      status: 'preview',
      novel_id: NOVEL_ID,
      character_index: 0,
      snapshot: { name: '林远', description: '青云城少年', relationships: ['苏清：青梅竹马'] },
      fields: {
        name: '林远',
        identity: '',
        personality: [],
        background: '青云城少年',
        relationships: [{ target: '苏清', relation: '青梅竹马' }]
      },
      missing_fields: ['identity', 'personality', 'background'],
      candidates: [
        { character_id: ENTRY_ID, title: '林远', name: '林远', matched_on: 'name' }
      ],
      current_link: null
    });
    expect(preview.missing_fields).toEqual(['identity', 'personality', 'background']);
    expect(preview.candidates[0]?.matched_on).toBe('name');
  });

  it('结果包含 created 与 promoted_at', () => {
    const result = promoteNovelCharacterResultSchema.parse({
      status: 'promoted',
      novel_id: NOVEL_ID,
      character_index: 0,
      character_id: ENTRY_ID,
      created: true,
      promoted_at: '2026-12-12T08:00:00.000Z'
    });
    expect(result.created).toBe(true);
  });
});

describe('createCharacterAppearanceRequestSchema / 结果（流程 B）', () => {
  it('source 默认 manual、allow_duplicate 默认 false', () => {
    const parsed = createCharacterAppearanceRequestSchema.parse({ name: '苏清' });
    expect(parsed.source).toBe('manual');
    expect(parsed.allow_duplicate).toBe(false);
  });

  it('拒绝非法 source、超长姓名与未知字段', () => {
    expect(() =>
      createCharacterAppearanceRequestSchema.parse({ name: '苏清', source: 'semantic' })
    ).toThrow();
    expect(() =>
      createCharacterAppearanceRequestSchema.parse({ name: 'x'.repeat(61) })
    ).toThrow();
    expect(() =>
      createCharacterAppearanceRequestSchema.parse({ name: '苏清', linked_character_id: ENTRY_ID })
    ).toThrow();
  });

  it('重名候选结果可直接解析', () => {
    const duplicate = createCharacterAppearanceResultSchema.parse({
      status: 'duplicate',
      character_id: null,
      appearance_id: null,
      candidates: [{ character_id: ENTRY_ID, name: '苏清', matched_on: 'alias' }]
    });
    expect(duplicate.status).toBe('duplicate');
  });
});
