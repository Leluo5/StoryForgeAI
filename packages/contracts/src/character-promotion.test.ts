import { describe, expect, it } from 'vitest';
import { novelCharacterSchema } from './knowledge';
import {
  characterPromotionOverridesSchema,
  promoteNovelCharactersBatchRequestSchema,
  promoteNovelCharactersBatchResponseSchema,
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
      current_link: null,
      tags: ['玄幻'],
      tag_refs: [{ slug: '玄幻', name: '玄幻', scope: 'author', work_id: null }],
      tag_scope: { work_id: null, entity_work_id: null }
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
      promoted_at: '2026-12-12T08:00:00.000Z',
      tags: ['玄幻', '林远'],
      tag_refs: [
        { slug: '玄幻', name: '玄幻', scope: 'work', work_id: ENTRY_ID },
        { slug: '林远', name: '林远', scope: 'work', work_id: ENTRY_ID }
      ],
      tag_scope: { work_id: ENTRY_ID, entity_work_id: ENTRY_ID }
    });
    expect(result.created).toBe(true);
  });
});

describe('提升请求 / 响应 · 标签携带（D-4 卷 R2 第二部）', () => {
  it('tags 可选、兼容展示名与 slug；tag_scope 两域可单独省略', () => {
    const parsed = promoteNovelCharacterRequestSchema.parse({
      name: '林远',
      tags: ['玄幻', 'linyuan'],
      tag_scope: { work_id: ENTRY_ID }
    });
    expect(parsed.tags).toEqual(['玄幻', 'linyuan']);
    expect(parsed.tag_scope).toEqual({ work_id: ENTRY_ID });
    // 不传 tags / tag_scope 时由服务端按细则默认组装与推导
    const bare = promoteNovelCharacterRequestSchema.parse({ name: '林远' });
    expect(bare.tags).toBeUndefined();
    expect(bare.tag_scope).toBeUndefined();
  });

  it('拒绝未知域字段、空标签与超量标签', () => {
    expect(() =>
      promoteNovelCharacterRequestSchema.parse({ name: '林远', tag_scope: { author_id: ENTRY_ID } })
    ).toThrow();
    expect(() =>
      promoteNovelCharacterRequestSchema.parse({ name: '林远', tags: [''] })
    ).toThrow();
    expect(() =>
      promoteNovelCharacterRequestSchema.parse({
        name: '林远',
        tags: Array.from({ length: 21 }, (_, index) => `标签${index}`)
      })
    ).toThrow();
  });

  it('响应 tag_refs 可区分同 slug 的作者域与作品域标签', () => {
    const preview = promoteNovelCharacterPreviewSchema.parse({
      status: 'preview',
      novel_id: NOVEL_ID,
      character_index: 0,
      snapshot: { name: '林远', description: '青云城少年' },
      fields: {
        name: '林远',
        identity: '',
        personality: [],
        background: '青云城少年',
        relationships: []
      },
      missing_fields: ['identity', 'personality', 'background'],
      candidates: [],
      current_link: null,
      tags: ['玄幻', '玄幻'],
      tag_refs: [
        { slug: '玄幻', name: '玄幻', scope: 'author', work_id: null },
        { slug: '玄幻', name: '玄幻', scope: 'work', work_id: ENTRY_ID }
      ],
      tag_scope: { work_id: ENTRY_ID, entity_work_id: null }
    });
    expect(preview.tag_refs.map((ref) => ref.scope)).toEqual(['author', 'work']);
    expect(preview.tag_scope.entity_work_id).toBeNull();
  });

  it('响应缺 tag_scope / tag_refs 不可解析（服务端始终回传确定域）', () => {
    expect(() =>
      promoteNovelCharacterResultSchema.parse({
        status: 'promoted',
        novel_id: NOVEL_ID,
        character_index: 0,
        character_id: ENTRY_ID,
        created: true,
        promoted_at: '2026-12-12T08:00:00.000Z',
        tags: [],
        tag_refs: []
      })
    ).toThrow();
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

describe('promoteNovelCharactersBatchRequestSchema（P0-1 前半批量）', () => {
  const INDEX_A = 0;
  const INDEX_B = 3;

  it('confirm 默认 false；合法索引数组可解析', () => {
    const parsed = promoteNovelCharactersBatchRequestSchema.parse({
      character_indexes: [INDEX_A, INDEX_B]
    });
    expect(parsed).toMatchObject({ character_indexes: [INDEX_A, INDEX_B], confirm: false });
    expect(
      promoteNovelCharactersBatchRequestSchema.parse({
        character_indexes: [INDEX_A],
        confirm: true
      }).confirm
    ).toBe(true);
  });

  it('空数组 / 超 50 项 / 重复索引 / 非整数 / 负数均拒绝', () => {
    expect(() => promoteNovelCharactersBatchRequestSchema.parse({ character_indexes: [] })).toThrow();
    expect(() =>
      promoteNovelCharactersBatchRequestSchema.parse({ character_indexes: Array.from({ length: 51 }, (_, i) => i) })
    ).toThrow();
    expect(() =>
      promoteNovelCharactersBatchRequestSchema.parse({ character_indexes: [INDEX_A, INDEX_A] })
    ).toThrow();
    expect(() =>
      promoteNovelCharactersBatchRequestSchema.parse({ character_indexes: [1.5] })
    ).toThrow();
    expect(() =>
      promoteNovelCharactersBatchRequestSchema.parse({ character_indexes: [-1] })
    ).toThrow();
  });

  it('未知键拒绝（strict）；批量单项结果与响应可解析', () => {
    expect(() =>
      promoteNovelCharactersBatchRequestSchema.parse({
        character_indexes: [INDEX_A],
        mode: 'merge'
      })
    ).toThrow();

    const response = promoteNovelCharactersBatchResponseSchema.parse({
      novel_id: ENTRY_ID,
      results: [
        { character_index: 0, status: 'promoted', character_id: ENTRY_ID, created: true, name: '林远', missing_fields: [], candidates: [], error: null },
        { character_index: 1, status: 'duplicate', character_id: null, created: null, name: '苏清', missing_fields: [], candidates: [{ character_id: ENTRY_ID, title: '林远档案', name: '林远', matched_on: 'name' }], error: null },
        { character_index: 9, status: 'invalid', character_id: null, created: null, name: null, missing_fields: [], candidates: [], error: 'index out of range' }
      ],
      promoted: 1,
      duplicates: 1,
      invalid: 1,
      failed: 0
    });
    expect(response.results).toHaveLength(3);
    expect(response.promoted).toBe(1);
  });
});
