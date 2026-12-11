import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  createWritingFixture,
  destroyWritingFixture,
  type WritingFixture
} from '../../test/writing-fixture';
import { CharacterEntity } from '../database/character.entity';
import { WorkCharacterBindingEntity } from '../database/work-character-binding.entity';
import { env } from '../config/env';
import { CharacterProfileBindingService } from './character-profile-binding.service';

// RA-3 T02 单测（真实 PG）：合并视图服务门禁 G1
// 覆盖：合并优先级（覆盖>全局>实例）、空值(null/'')不覆盖、只读字段(arc/key_quotes)、
//       三种 binding_mode、无绑定行纯作品角色、归属校验(作品非本人/角色跨作/来源指向他人 404)、
//       开关关闭退化为只读全局档案。

let fixture: WritingFixture;
let service: CharacterProfileBindingService;
let authorId: string;
let workId: string;
let characterId: string;
let globalEntryId: string;
let originalFlag: boolean;

// characterStructuredSchema 约束：personality string[] (min3)，background min100
const GLOBAL_STRUCTURED = {
  name: '沈昭（全局）',
  identity: '全局身份',
  personality: ['谨慎', '内敛', '理性'],
  background:
    '这是一个足够长的全局背景描述，用于满足 character 条目 structured 字段的最小长度约束，超过一百个字符以确保合法。',
  relationships: [],
  speech_style: '全局语癖',
  arc: '全局弧光',
  abilities: ['洞察', '谋略'],
  aliases: ['昭儿'],
  key_quotes: ['全局名言'],
  notes: '全局笔记'
};

async function insertGlobalEntry(overrides: { owner_id?: string; deleted_at?: string | null } = {}): Promise<string> {
  const id = randomUUID();
  await fixture.dataSource.query(
    `INSERT INTO knowledge_entries
       (id, title, title_key, entry_type, owner_id, library_scope, original_text,
        content_hash, structure_status, structured, deleted_at)
     VALUES ($1, $2, $2, 'character', $3, 'global', $4, $5, 'ready', $6::jsonb, $7)`,
    [
      id,
      '沈昭档案',
      overrides.owner_id ?? authorId,
      '沈昭档案原文',
      'a'.repeat(64),
      JSON.stringify(GLOBAL_STRUCTURED),
      overrides.deleted_at ?? null
    ]
  );
  return id;
}

async function insertBinding(overrides: {
  binding_mode?: string;
  overrides?: Record<string, unknown>;
  source_character_id?: string | null;
} = {}): Promise<void> {
  await fixture.dataSource.getRepository(WorkCharacterBindingEntity).save({
    id: randomUUID(),
    work_id: workId,
    character_id: characterId,
    source_character_id: overrides.source_character_id === undefined ? globalEntryId : overrides.source_character_id,
    binding_mode: overrides.binding_mode ?? 'merged',
    overrides: overrides.overrides ?? {}
  });
}

beforeEach(async () => {
  originalFlag = env.CHARACTER_BINDING_V2;
  env.CHARACTER_BINDING_V2 = true;
  fixture = await createWritingFixture();
  authorId = fixture.authorId;
  workId = fixture.workId;
  service = new CharacterProfileBindingService(fixture.dataSource);
  const character = await fixture.dataSource.getRepository(CharacterEntity).save({
    id: randomUUID(),
    work_id: workId,
    name: '沈昭',
    name_key: `bind_${randomUUID().slice(0, 8)}`,
    identity: '实例身份',
    personality: '实例人格',
    experience: '实例经历',
    age: 25,
    gender: '女',
    country_region: '中原',
    occupation: '谋士'
  });
  characterId = character.id;
  globalEntryId = await insertGlobalEntry();
});

afterEach(async () => {
  env.CHARACTER_BINDING_V2 = originalFlag;
  await destroyWritingFixture(fixture);
});

describe('CharacterProfileBindingService.getMergedProfile 合并优先级', () => {
  it('merged 默认：覆盖 > 全局 structured > 作品实例列', async () => {
    await insertBinding({
      binding_mode: 'merged',
      overrides: {
        identity: '覆盖身份',
        background: '覆盖背景',
        personality: '覆盖人格'
      }
    });

    const result = await service.getMergedProfile(authorId, workId, characterId);

    expect(result.has_binding).toBe(true);
    expect(result.binding_mode).toBe('merged');
    // 覆盖生效
    expect(result.merged.identity).toBe('覆盖身份');
    expect(result.merged.background).toBe('覆盖背景');
    expect(result.merged.personality).toBe('覆盖人格');
    // 未覆盖字段回退全局
    expect(result.merged.name).toBe('沈昭（全局）');
    expect(result.merged.speech_style).toBe('全局语癖');
    expect(result.merged.abilities).toEqual(['洞察', '谋略']);
    expect(result.merged.notes).toBe('全局笔记');
  });

  it('无覆盖字段时回退全局 structured 值', async () => {
    await insertBinding({ binding_mode: 'merged', overrides: {} });

    const result = await service.getMergedProfile(authorId, workId, characterId);

    expect(result.merged.identity).toBe('全局身份');
    expect(result.merged.personality).toBe('谨慎、内敛、理性');
    expect(result.merged.background).toContain('足够长的全局背景');
  });
});

describe('CharacterProfileBindingService.getMergedProfile 空值不覆盖', () => {
  it('覆盖值为 null 时不覆盖，回退全局值', async () => {
    await insertBinding({
      binding_mode: 'merged',
      overrides: { identity: null, background: null }
    });

    const result = await service.getMergedProfile(authorId, workId, characterId);

    expect(result.merged.identity).toBe('全局身份');
    expect(result.merged.background).toContain('足够长的全局背景');
  });

  it('覆盖值为空字符串时不覆盖，回退实例列值', async () => {
    await insertBinding({
      binding_mode: 'merged',
      overrides: { personality: '', identity: '' }
    });

    const result = await service.getMergedProfile(authorId, workId, characterId);

    // 覆盖空串回退实例列（无全局 identity 时）；personality 回退全局
    expect(result.merged.identity).toBe('全局身份');
    expect(result.merged.personality).toBe('谨慎、内敛、理性');
  });
});

describe('CharacterProfileBindingService.getMergedProfile 只读字段', () => {
  it('arc 与 key_quotes 永远来自全局，覆盖层不含只读键', async () => {
    await insertBinding({
      binding_mode: 'merged',
      overrides: { identity: '覆盖身份' }
    });

    const result = await service.getMergedProfile(authorId, workId, characterId);

    // 只读字段永远来自全局档案
    expect(result.merged.arc).toBe('全局弧光');
    expect(result.merged.key_quotes).toEqual(['全局名言']);
    // 覆盖层不含只读键（DB CHECK 亦禁止，服务层不应写入）
    const raw = await fixture.dataSource.query(
      `SELECT overrides FROM work_character_bindings WHERE work_id = $1 AND character_id = $2`,
      [workId, characterId]
    );
    expect(raw[0].overrides).not.toHaveProperty('arc');
    expect(raw[0].overrides).not.toHaveProperty('key_quotes');
  });
});

describe('CharacterProfileBindingService.getMergedProfile 三种 binding_mode', () => {
  it('global 模式：忽略覆盖，只读全局', async () => {
    await insertBinding({
      binding_mode: 'global',
      overrides: { identity: '覆盖身份', background: '覆盖背景' }
    });

    const result = await service.getMergedProfile(authorId, workId, characterId);

    expect(result.binding_mode).toBe('global');
    expect(result.merged.identity).toBe('全局身份');
    expect(result.merged.background).toContain('足够长的全局背景');
    // 实例列兜底（六维列始终取实例）
    expect(result.merged.age).toBe(25);
  });

  it('instance 模式：忽略全局，只读覆盖', async () => {
    await insertBinding({
      binding_mode: 'instance',
      overrides: { identity: '覆盖身份', background: '覆盖背景' }
    });

    const result = await service.getMergedProfile(authorId, workId, characterId);

    expect(result.binding_mode).toBe('instance');
    expect(result.merged.identity).toBe('覆盖身份');
    expect(result.merged.background).toBe('覆盖背景');
    // 无覆盖的扩展字段不出现（无全局来源）
    expect(result.merged.arc).toBeUndefined();
    expect(result.merged.notes).toBeUndefined();
  });

  it('instance 模式无覆盖时回退实例列', async () => {
    await insertBinding({ binding_mode: 'instance', overrides: {} });

    const result = await service.getMergedProfile(authorId, workId, characterId);

    expect(result.merged.identity).toBe('实例身份');
    expect(result.merged.personality).toBe('实例人格');
    expect(result.merged.experience).toBe('实例经历');
  });
});

describe('CharacterProfileBindingService.getMergedProfile 无绑定行', () => {
  it('无绑定行按纯作品角色返回，只含作品实例字段', async () => {
    const result = await service.getMergedProfile(authorId, workId, characterId);

    expect(result.has_binding).toBe(false);
    expect(result.binding_mode).toBe('merged');
    expect(result.source_character_id).toBeNull();
    expect(result.merged.name).toBe('沈昭');
    expect(result.merged.identity).toBe('实例身份');
    expect(result.merged.personality).toBe('实例人格');
    expect(result.merged.experience).toBe('实例经历');
    expect(result.merged.age).toBe(25);
    // 无全局来源，扩展字段不出现
    expect(result.merged.background).toBeUndefined();
    expect(result.merged.arc).toBeUndefined();
    expect(result.merged.key_quotes).toBeUndefined();
  });
});

describe('CharacterProfileBindingService.getMergedProfile 归属校验', () => {
  it('作品非本人返回 404', async () => {
    await expect(
      service.getMergedProfile(fixture.otherAuthorId, workId, characterId)
    ).rejects.toMatchObject({ status: 404 });
  });

  it('角色不属该作品返回 404', async () => {
    const otherWork = await fixture.dataSource.query(
      `INSERT INTO works (id, author_id, title) VALUES (gen_random_uuid(), $1, '他作') RETURNING id`,
      [authorId]
    );
    const otherCharacter = await fixture.dataSource.getRepository(CharacterEntity).save({
      id: randomUUID(),
      work_id: otherWork[0].id,
      name: '林澈',
      name_key: `bind_${randomUUID().slice(0, 8)}`,
      personality: '外向'
    });

    await expect(
      service.getMergedProfile(authorId, workId, otherCharacter.id)
    ).rejects.toMatchObject({ status: 404 });
  });

  it('来源指向他人条目返回 404', async () => {
    // 指向其他作者全局条目
    const foreignEntry = await insertGlobalEntry({ owner_id: fixture.otherAuthorId });
    await insertBinding({ source_character_id: foreignEntry });

    await expect(
      service.getMergedProfile(authorId, workId, characterId)
    ).rejects.toMatchObject({ status: 404 });
  });

  it('来源为软删条目返回 404', async () => {
    const deletedEntry = await insertGlobalEntry({ deleted_at: '2026-03-01T00:00:00.000Z' });
    await insertBinding({ source_character_id: deletedEntry });

    await expect(
      service.getMergedProfile(authorId, workId, characterId)
    ).rejects.toMatchObject({ status: 404 });
  });
});

describe('CharacterProfileBindingService.getMergedProfile 开关关闭退化', () => {
  it('开关关闭时忽略覆盖，退化为只读全局档案', async () => {
    env.CHARACTER_BINDING_V2 = false;
    await insertBinding({
      binding_mode: 'merged',
      overrides: { identity: '覆盖身份', background: '覆盖背景' }
    });

    const result = await service.getMergedProfile(authorId, workId, characterId);

    expect(result.merged.identity).toBe('全局身份');
    expect(result.merged.background).toContain('足够长的全局背景');
    expect(result.merged.arc).toBe('全局弧光');
  });
});
