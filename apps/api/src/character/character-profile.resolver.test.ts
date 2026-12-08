// RA-0 T03 读取层单测（真实 PostgreSQL）：开关、合并优先级、stale 降级、截断
// 真源：docs/02-技术与架构/角色档案双层模型与身份映射技术方案.md §4.4/§5.2/§9、
// 架构决策记录/0004-角色档案双层模型与身份映射决策.md 决策 7/8
import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  createWritingFixture,
  destroyWritingFixture,
  type WritingFixture
} from '../../test/writing-fixture';
import { env } from '../config/env';
import { CharacterEntity } from '../database/character.entity';
import { CharacterAliasEntity } from '../database/character-alias.entity';
import { KnowledgeEntryEntity } from '../database/knowledge-entry.entity';
import { KnowledgeWorkRefEntity } from '../database/knowledge-work-ref.entity';
import { CharacterProfileResolver } from './character-profile.resolver';
import { normalizeAliasKey, normalizeName } from './character-candidate.normalize';

let fixture: WritingFixture;
let resolver: CharacterProfileResolver;
let originalFlag: boolean;

beforeEach(async () => {
  fixture = await createWritingFixture();
  resolver = new CharacterProfileResolver(fixture.dataSource);
  originalFlag = env.CHARACTER_PROFILE_LINKING;
  env.CHARACTER_PROFILE_LINKING = true;
});

afterEach(() => {
  env.CHARACTER_PROFILE_LINKING = originalFlag;
  destroyWritingFixture(fixture);
});

async function createGlobalEntry(
  structured: Record<string, unknown>,
  overrides?: { title?: string; structure_status?: string; deleted_at?: Date | null }
): Promise<KnowledgeEntryEntity> {
  const repo = fixture.dataSource.getRepository(KnowledgeEntryEntity);
  return repo.save(
    repo.create({
      id: randomUUID(),
      owner_id: fixture.authorId,
      library_scope: 'global',
      work_id: null,
      entry_type: 'character',
      type_source: 'manual',
      title: overrides?.title ?? '林砚全局档案',
      title_key: randomUUID(),
      original_text: '原始素材',
      content_hash: randomUUID().replace(/-/g, '').padEnd(64, '0').slice(0, 64),
      search_text: '',
      structured,
      structure_status: overrides?.structure_status ?? 'ready',
      deleted_at: overrides?.deleted_at ?? null,
      origin: 'manual',
      version: 1
    })
  );
}

async function createRef(
  entryId: string,
  snapshot: Record<string, unknown>
): Promise<KnowledgeWorkRefEntity> {
  const repo = fixture.dataSource.getRepository(KnowledgeWorkRefEntity);
  return repo.save(
    repo.create({
      id: randomUUID(),
      owner_id: fixture.authorId,
      work_id: fixture.workId,
      entry_id: entryId,
      snapshot_title: '林砚全局档案',
      snapshot_type: 'character',
      snapshot_structured: snapshot,
      added_by: fixture.authorId
    })
  );
}

async function createCharacter(options?: {
  profile_mode?: 'detached' | 'linked';
  source_character_id?: string | null;
  profile_overrides?: Record<string, unknown> | null;
}): Promise<CharacterEntity> {
  const repo = fixture.dataSource.getRepository(CharacterEntity);
  return repo.save(
    repo.create({
      id: randomUUID(),
      work_id: fixture.workId,
      name: '林砚',
      name_key: normalizeName('林砚'),
      identity: '作品列身份',
      age: 28,
      gender: '男',
      personality: '作品列性格',
      experience: '作品列经历',
      country_region: '北境',
      faith: null,
      faction: '藏镜阁',
      race: '人族',
      occupation: '账房',
      age_band: '20s',
      attributes: [],
      avatar_asset_id: null,
      status: 'active',
      merged_into_id: null,
      archived_at: null,
      archived_by: null,
      origin: 'manual',
      version: 1,
      profile_mode: options?.profile_mode ?? 'detached',
      source_character_id: options?.source_character_id ?? null,
      // DB 列 NOT NULL DEFAULT '{}'（迁移 1762200000000）
      profile_overrides: options?.profile_overrides ?? {},
      profile_linked_at: null
    })
  );
}

async function addAlias(characterId: string, alias: string): Promise<void> {
  const repo = fixture.dataSource.getRepository(CharacterAliasEntity);
  await repo.save(
    repo.create({
      id: randomUUID(),
      work_id: fixture.workId,
      character_id: characterId,
      alias,
      alias_key: normalizeAliasKey(alias)
    })
  );
}

const GLOBAL_STRUCTURED: Record<string, unknown> = {
  identity: '全局身份（来自知识库）',
  personality: ['冷静', '谨慎', '记仇'],
  background: '全局背景设定，用于覆盖作品列的经历字段。'.repeat(4),
  speech_style: '慢条斯理',
  appearance: '青衫落拓',
  arc: '从账房到执印',
  abilities: ['心算', '摹印'],
  key_quotes: ['账要平，人也要平'],
  notes: '备注'
};

describe('CharacterProfileResolver · 开关', () => {
  it('开关关闭时返回空 Map（零额外查询，R0-1）', async () => {
    const entry = await createGlobalEntry(GLOBAL_STRUCTURED);
    const character = await createCharacter({
      profile_mode: 'linked',
      source_character_id: entry.id
    });
    env.CHARACTER_PROFILE_LINKING = false;
    try {
      const resolved = await resolver.resolve(fixture.authorId, fixture.workId, [character]);
      expect(resolved.size).toBe(0);
    } finally {
      env.CHARACTER_PROFILE_LINKING = true;
    }
  });

  it('开关开启时 detached 行返回 mode=detached 且 merged 为空', async () => {
    const character = await createCharacter();
    const resolved = await resolver.resolve(fixture.authorId, fixture.workId, [character]);
    const result = resolved.get(character.id);
    expect(result).toBeDefined();
    expect(result!.profile_source).toEqual({
      mode: 'detached',
      source_character_id: null,
      source_title: null,
      source_version: null,
      has_overrides: false,
      stale: false,
      truncated_fields: []
    });
    expect(result!.merged).toEqual({});
  });
});

describe('CharacterProfileResolver · 合并优先级（覆盖 > 全局 > 现有列）', () => {
  it('linked 行按优先级合并，扩展字段仅来自全局档案，name 不参与合并', async () => {
    const entry = await createGlobalEntry(GLOBAL_STRUCTURED);
    const character = await createCharacter({
      profile_mode: 'linked',
      source_character_id: entry.id,
      profile_overrides: { faction: '覆灭的旧帮', identity: null }
    });
    const resolved = await resolver.resolve(fixture.authorId, fixture.workId, [character]);
    const result = resolved.get(character.id)!;

    // 覆盖层：faction 改写、identity 显式置空（null 生效）
    expect(result.merged.faction).toBe('覆灭的旧帮');
    expect(result.merged.identity).toBeNull();
    // 全局层：personality 数组按「、」拼接、experience ← background、扩展字段
    expect(result.merged.personality).toBe('冷静、谨慎、记仇');
    expect(result.merged.experience).toBe(GLOBAL_STRUCTURED.background);
    expect(result.merged.background).toBe(GLOBAL_STRUCTURED.background);
    expect(result.merged.speech_style).toBe('慢条斯理');
    expect(result.merged.appearance).toBe('青衫落拓');
    expect(result.merged.abilities).toEqual(['心算', '摹印']);
    // 现有列兜底：六维无覆盖时取作品列
    expect(result.merged.country_region).toBe('北境');
    expect(result.merged.occupation).toBe('账房');
    // name 永远取 characters.name，不参与合并（ADR-0004 决策 7）
    expect(result.merged.name).toBeUndefined();

    expect(result.profile_source.mode).toBe('linked');
    expect(result.profile_source.source_character_id).toBe(entry.id);
    expect(result.profile_source.source_title).toBe('林砚全局档案');
    expect(result.profile_source.has_overrides).toBe(true);
    expect(result.profile_source.stale).toBe(false);
    expect(result.profile_source.truncated_fields).toEqual([]);

    const reloaded = await fixture.dataSource
      .getRepository(KnowledgeEntryEntity)
      .findOneByOrFail({ id: entry.id });
    expect(result.profile_source.source_version).toBe(
      reloaded.updated_at.toISOString().slice(0, 10)
    );
  });

  it('别名并集去重：现有别名 + 全局 structured.aliases', async () => {
    const entry = await createGlobalEntry({ ...GLOBAL_STRUCTURED, aliases: ['阿砚', '小砚'] });
    const character = await createCharacter({
      profile_mode: 'linked',
      source_character_id: entry.id
    });
    await addAlias(character.id, '阿砚');
    await addAlias(character.id, '旧称');
    const aliases = await fixture.dataSource.getRepository(CharacterAliasEntity).find({
      where: { character_id: character.id }
    });

    const resolved = await resolver.resolve(
      fixture.authorId,
      fixture.workId,
      [character],
      new Map([[character.id, aliases]])
    );
    // alias 表查询无 order by，顺序不作承诺，按集合断言
    expect([...(resolved.get(character.id)!.merged.aliases ?? [])].sort())
      .toEqual(['阿砚', '旧称', '小砚'].sort());
  });
});

describe('CharacterProfileResolver · stale 判定与降级', () => {
  it('条目软删时降级到 ref 快照并标记 stale', async () => {
    const snapshot = {
      identity: '快照身份',
      personality: ['快照甲', '快照乙', '快照丙'],
      background: '快照背景设定，用于软删后的读取降级。'.repeat(3)
    };
    const entry = await createGlobalEntry(GLOBAL_STRUCTURED, { deleted_at: new Date() });
    await createRef(entry.id, snapshot);
    const character = await createCharacter({
      profile_mode: 'linked',
      source_character_id: entry.id
    });

    const resolved = await resolver.resolve(fixture.authorId, fixture.workId, [character]);
    const result = resolved.get(character.id)!;
    expect(result.profile_source.stale).toBe(true);
    expect(result.profile_source.source_title).toBe('林砚全局档案');
    expect(result.merged.identity).toBe('快照身份');
    expect(result.merged.personality).toBe('快照甲、快照乙、快照丙');
    expect(result.merged.experience).toBe(snapshot.background);
  });

  it('结构未就绪（非 ready）同样 stale 并降级到 ref 快照', async () => {
    const snapshot = { identity: '未就绪快照', personality: ['甲', '乙', '丙'] };
    const entry = await createGlobalEntry(GLOBAL_STRUCTURED, { structure_status: 'structuring' });
    await createRef(entry.id, snapshot);
    const character = await createCharacter({
      profile_mode: 'linked',
      source_character_id: entry.id
    });

    const resolved = await resolver.resolve(fixture.authorId, fixture.workId, [character]);
    const result = resolved.get(character.id)!;
    expect(result.profile_source.stale).toBe(true);
    expect(result.merged.identity).toBe('未就绪快照');
  });

  it('硬删（source_character_id 为空）直接用现有列并标记 stale', async () => {
    const character = await createCharacter({
      profile_mode: 'linked',
      source_character_id: null
    });

    const resolved = await resolver.resolve(fixture.authorId, fixture.workId, [character]);
    const result = resolved.get(character.id)!;
    expect(result.profile_source.stale).toBe(true);
    expect(result.profile_source.source_character_id).toBeNull();
    expect(result.profile_source.source_title).toBeNull();
    expect(result.profile_source.source_version).toBeNull();
    expect(result.merged.identity).toBe('作品列身份');
    expect(result.merged.personality).toBe('作品列性格');
    expect(result.merged.experience).toBe('作品列经历');
    // 扩展字段不来自现有列，不返回
    expect(result.merged.background).toBeUndefined();
  });
});

describe('CharacterProfileResolver · 截断规则（ADR-0004 决策 8）', () => {
  it('identity 超 80、personality 超 2000、aliases 超 10 时截断并记录', async () => {
    const structured = {
      ...GLOBAL_STRUCTURED,
      identity: '身'.repeat(100),
      personality: ['长'.repeat(2000), '短', '中'],
      aliases: Array.from({ length: 12 }, (_, index) => `全局别名${index}`)
    };
    const entry = await createGlobalEntry(structured);
    const character = await createCharacter({
      profile_mode: 'linked',
      source_character_id: entry.id
    });
    await addAlias(character.id, '作品别名');
    const aliases = await fixture.dataSource.getRepository(CharacterAliasEntity).find({
      where: { character_id: character.id }
    });

    const resolved = await resolver.resolve(
      fixture.authorId,
      fixture.workId,
      [character],
      new Map([[character.id, aliases]])
    );
    const result = resolved.get(character.id)!;
    expect(result.merged.identity).toHaveLength(80);
    expect(result.merged.personality).toHaveLength(2000);
    expect(result.merged.aliases).toHaveLength(10);
    expect(result.merged.aliases![0]).toBe('作品别名');
    expect(result.profile_source.truncated_fields).toEqual([
      'identity',
      'personality',
      'aliases'
    ]);
  });
});
