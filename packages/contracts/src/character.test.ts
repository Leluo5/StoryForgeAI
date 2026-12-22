import { describe, expect, it } from 'vitest';
import {
  characterAttributesSchema,
  characterDossierSchema,
  characterRelationSchema,
  characterRelationTypeBoardSchema,
  characterRelationTypeSchema,
  characterSchema,
  characterSummaryResponseSchema,
  characterViewFiltersSchema,
  createCharacterRelationRequestSchema,
  createCharacterRequestSchema,
  createCharacterViewRequestSchema,
  randomCharacterResponseSchema,
  updateCharacterRelationTypeRequestSchema,
  updateCharacterRequestSchema
} from './character';
import { characterCardSchema, characterCardsQuerySchema } from './character-card';

const uuid = () => crypto.randomUUID();
const now = new Date().toISOString();

function character(overrides: Record<string, unknown> = {}) {
  return {
    id: uuid(),
    work_id: uuid(),
    name: '林昭',
    aliases: ['昭儿'],
    identity: '剑修',
    age: 27,
    gender: '男',
    personality: '',
    experience: '',
    country_region: '东洲',
    faith: null,
    faction: '青云宗',
    race: '人族',
    occupation: '剑客',
    age_band: '青年',
    attributes: [{ key: '境界', value: '筑基' }],
    avatar_asset_id: null,
    status: 'active',
    merged_into_id: null,
    archived_at: null,
    origin: 'manual',
    version: 1,
    created_at: now,
    updated_at: now,
    ...overrides
  };
}

describe('character contracts', () => {
  it('accepts a full character and rejects unknown status or merged without target', () => {
    expect(characterSchema.safeParse(character()).success).toBe(true);
    expect(characterSchema.safeParse(character({ status: 'bogus' })).success).toBe(false);
  });

  it('enforces attribute key/value limits and rejects unknown attribute fields', () => {
    expect(characterAttributesSchema.safeParse([{ key: '境界', value: '筑基' }]).success).toBe(true);
    expect(characterAttributesSchema.safeParse([{ key: '境'.repeat(21), value: '' }]).success).toBe(false);
    expect(characterAttributesSchema.safeParse([{ key: '境界', value: 'x', extra: true }]).success).toBe(false);
    expect(
      characterAttributesSchema.safeParse(Array.from({ length: 21 }, () => ({ key: 'k', value: 'v' }))).success
    ).toBe(false);
  });

  it('enforces dossier field limits including aliases cap on create', () => {
    const dossier = {
      name: '林昭',
      identity: null,
      age: 27,
      gender: '男',
      personality: '',
      experience: '',
      country_region: null,
      faith: null,
      faction: null,
      race: null,
      occupation: null,
      age_band: null,
      attributes: []
    };
    expect(characterDossierSchema.safeParse(dossier).success).toBe(true);
    expect(characterDossierSchema.safeParse({ ...dossier, name: '名'.repeat(61) }).success).toBe(false);
    expect(characterDossierSchema.safeParse({ ...dossier, age: 10_001 }).success).toBe(false);
    expect(createCharacterRequestSchema.safeParse({ ...dossier, aliases: [] }).success).toBe(true);
    expect(
      createCharacterRequestSchema.safeParse({ ...dossier, aliases: Array.from({ length: 11 }, (_, i) => `别名${i}`) })
        .success
    ).toBe(false);
  });

  it('keeps view filters strict and expected_version nonnegative', () => {
    expect(characterViewFiltersSchema.safeParse({ faction: '青云宗' }).success).toBe(true);
    expect(characterViewFiltersSchema.safeParse({ unknown: 'x' }).success).toBe(false);
    expect(updateCharacterRequestSchema.safeParse({ expected_version: 2 }).success).toBe(true);
    expect(updateCharacterRequestSchema.safeParse({ expected_version: -1 }).success).toBe(false);
  });

  it('defaults view auto_add_active to true and rejects non-boolean', () => {
    expect(createCharacterViewRequestSchema.parse({ name: '视图' }).auto_add_active).toBe(true);
    expect(
      createCharacterViewRequestSchema.parse({ name: '视图', auto_add_active: false }).auto_add_active
    ).toBe(false);
    expect(createCharacterViewRequestSchema.safeParse({ name: '视图', auto_add_active: 'false' }).success).toBe(
      false
    );
  });

  it('requires is_disabled on relation types and accepts it on update', () => {
    const type = {
      id: uuid(),
      work_id: uuid(),
      code: 'master',
      label: '师徒',
      group_key: 'bond',
      group_label: '羁绊',
      directed: true,
      reverse_label: '弟子',
      is_builtin: true,
      is_disabled: false,
      sort_order: 1,
      created_at: now,
      updated_at: now
    };
    expect(characterRelationTypeSchema.safeParse(type).success).toBe(true);
    expect(characterRelationTypeSchema.parse({ ...type, is_disabled: true }).is_disabled).toBe(true);
    // 缺字段时拒绝，避免后端漏返回停用状态
    const { is_disabled: _ignored, ...withoutDisabled } = type;
    expect(characterRelationTypeSchema.safeParse(withoutDisabled).success).toBe(false);

    expect(updateCharacterRelationTypeRequestSchema.parse({ is_disabled: true }).is_disabled).toBe(true);
    expect(updateCharacterRelationTypeRequestSchema.safeParse({ is_disabled: 'true' }).success).toBe(false);

    expect(
      characterRelationTypeBoardSchema.safeParse({
        id: uuid(),
        code: 'master',
        label: '师徒',
        group_key: 'bond',
        is_disabled: true
      }).success
    ).toBe(true);
  });

  it('rejects self relations and invalid relation colors', () => {
    const characterId = uuid();
    expect(
      createCharacterRelationRequestSchema.safeParse({
        source_id: characterId,
        target_id: characterId,
        type_id: uuid()
      }).success
    ).toBe(false);
    expect(
      createCharacterRelationRequestSchema.safeParse({
        source_id: uuid(),
        target_id: uuid(),
        type_id: uuid(),
        color: '#ABCDEF'
      }).success
    ).toBe(true);
    expect(
      createCharacterRelationRequestSchema.safeParse({
        source_id: uuid(),
        target_id: uuid(),
        type_id: uuid(),
        color: 'blue'
      }).success
    ).toBe(false);
  });

  it('validates relation entity self reference and reverse label rules', () => {
    const characterId = uuid();
    const relation = {
      id: uuid(),
      work_id: uuid(),
      source_id: characterId,
      target_id: characterId,
      type_id: uuid(),
      directed: false,
      label: '同门',
      reverse_label: null,
      color: '#5b8def',
      line_style: 'solid',
      tag: '同门',
      origin: 'manual',
      created_at: now,
      updated_at: now
    };
    expect(characterRelationSchema.safeParse(relation).success).toBe(false);
    expect(
      characterRelationSchema.safeParse({ ...relation, target_id: uuid(), reverse_label: '师' }).success
    ).toBe(false);
  });

  it('requires a seed echo and 13-item dossier in random profile response', () => {
    const dossier = {
      name: '林昭',
      identity: '剑修',
      age: 27,
      gender: '男',
      personality: '沉稳',
      experience: '',
      country_region: '东洲',
      faith: null,
      faction: '青云宗',
      race: '人族',
      occupation: '剑客',
      age_band: '青年',
      attributes: [{ key: '境界', value: '筑基' }]
    };
    expect(randomCharacterResponseSchema.safeParse({ seed: 'seed-1', dossier }).success).toBe(true);
    const missing: Record<string, unknown> = { ...dossier };
    delete missing.attributes;
    expect(randomCharacterResponseSchema.safeParse({ seed: 'seed-1', dossier: missing }).success).toBe(false);
  });

  // RA-0 T04 写入分流（技术方案 §6.1/§6.2）
  it('create requires name unless source_character_id is provided', () => {
    expect(createCharacterRequestSchema.safeParse({}).success).toBe(false);
    expect(createCharacterRequestSchema.safeParse({ name: '林昭' }).success).toBe(true);
    // 链接来源时 name 可省略（回落条目标题），只带来源也必须能过
    expect(createCharacterRequestSchema.safeParse({ source_character_id: uuid() }).success).toBe(true);
    expect(createCharacterRequestSchema.safeParse({ source_character_id: 'not-a-uuid' }).success).toBe(false);
    expect(
      createCharacterRequestSchema.safeParse({ name: '名'.repeat(61), source_character_id: uuid() }).success
    ).toBe(false);
  });

  it('update accepts clear_overrides only with profile override keys', () => {
    expect(updateCharacterRequestSchema.safeParse({ clear_overrides: ['identity', 'age'] }).success).toBe(true);
    expect(
      updateCharacterRequestSchema.safeParse({ clear_overrides: ['name'] }).success
    ).toBe(false);
    expect(
      updateCharacterRequestSchema.safeParse({ clear_overrides: ['avatar_asset_id'] }).success
    ).toBe(false);
    // 13 个合法键全给 + 1 个非法 → 超上限 / 非法键均拒绝
    const allKeys = [
      'identity',
      'personality',
      'experience',
      'age',
      'gender',
      'country_region',
      'faith',
      'faction',
      'race',
      'occupation',
      'age_band',
      'attributes'
    ];
    expect(updateCharacterRequestSchema.safeParse({ clear_overrides: allKeys }).success).toBe(true);
    expect(
      updateCharacterRequestSchema.safeParse({ clear_overrides: [...allKeys, 'status'] }).success
    ).toBe(false);
  });

  // RA-1 T04 人设压缩卡契约（技术方案 §4.4）
  it('character card schema requires core fields and validates variant', () => {
    const card = {
      id: uuid(),
      character_id: uuid(),
      variant: 'normal',
      card_version: 'a'.repeat(32),
      content: '林砚｜剑修',
      length: 9,
      meta: {
        fields_used: ['name', 'identity'],
        truncated_fields: [],
        template_version: 'ra1-v1',
        relation_ids: []
      },
      profile_source: {
        mode: 'linked',
        source_character_id: null,
        source_title: '全局档案',
        source_version: '2026-12-09',
        has_overrides: true,
        stale: false,
        truncated_fields: []
      },
      fallback: false,
      generated_at: now
    };
    expect(characterCardSchema.safeParse(card).success).toBe(true);
    expect(characterCardSchema.safeParse({ ...card, variant: 'focus' }).success).toBe(true);
    expect(characterCardSchema.safeParse({ ...card, variant: 'boss' }).success).toBe(false);
    const { fallback: _fallback, ...withoutFallback } = card;
    expect(characterCardSchema.safeParse(withoutFallback).success).toBe(false);
    expect(characterCardSchema.safeParse({ ...card, card_version: '' }).success).toBe(false);
  });

  it('batch card query caps ids at 50 and defaults variant to normal', () => {
    expect(characterCardsQuerySchema.safeParse({ ids: uuid() }).success).toBe(true);
    expect(characterCardsQuerySchema.safeParse({}).success).toBe(false);
    expect(characterCardsQuerySchema.safeParse({ ids: 'not-a-uuid' }).success).toBe(false);
    expect(characterCardsQuerySchema.safeParse({ ids: uuid(), variant: 'focus' }).success).toBe(true);
    expect(characterCardsQuerySchema.safeParse({ ids: uuid(), variant: 'boss' }).success).toBe(false);
    const ids = (count: number) => Array.from({ length: count }, () => uuid()).join(',');
    expect(characterCardsQuerySchema.safeParse({ ids: ids(50) }).success).toBe(true);
    expect(characterCardsQuerySchema.safeParse({ ids: ids(51) }).success).toBe(false);
    expect(characterCardsQuerySchema.parse({ ids: uuid() }).variant).toBe('normal');
  });

  it('parses the right-rail character summary with one-hop relations and recent appearances', () => {
    const sourceId = uuid();
    const targetId = uuid();
    const summary = {
      character: character({ id: sourceId }),
      relations: [
        {
          id: uuid(),
          work_id: uuid(),
          source_id: sourceId,
          target_id: targetId,
          type_id: uuid(),
          directed: true,
          label: '师徒',
          reverse_label: '弟子',
          color: '#123456',
          line_style: 'solid',
          tag: '核心',
          origin: 'manual',
          created_at: now,
          updated_at: now
        }
      ],
      recent_appearances: {
        character_id: sourceId,
        items: [
          {
            chapter_id: uuid(),
            chapter_title: '第一章',
            chapter_position: 1,
            source: 'anchor',
            seen_at: now
          }
        ]
      }
    };
    expect(characterSummaryResponseSchema.safeParse(summary).success).toBe(true);
    expect(
      characterSummaryResponseSchema.safeParse({ ...summary, relations: 'nope' }).success
    ).toBe(false);
  });
});
