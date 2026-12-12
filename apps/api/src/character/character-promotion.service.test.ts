import { randomUUID } from 'node:crypto';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import type { DataSource } from 'typeorm';
import { CharacterEntity } from '../database/character.entity';
import { ChapterCharacterAppearanceEntity } from '../database/chapter-character-appearance.entity';
import { KnowledgeEntryEntity } from '../database/knowledge-entry.entity';
import { AuditService } from '../revision/audit.service';
import { createWritingFixture, destroyWritingFixture, type WritingFixture } from '../../test/writing-fixture';
import { hashContent, normalizeTitleKey } from '../knowledge/knowledge.service';
import { CharacterService } from './character.service';
import { CharacterAppearanceService } from './character-appearance.service';
import { CharacterPromotionService } from './character-promotion.service';

// RA-4 T05 流程 B 单测（真实 PostgreSQL）：出场建档建 detached 角色行、
// 不写 linked_character_id、姓名/别名查重返回候选、allow_duplicate 才继续、归档可回滚。
describe('CharacterPromotionService · 流程 B 出场建档 (真实 PostgreSQL)', () => {
  let fixture: WritingFixture;
  let dataSource: DataSource;
  let promotion: CharacterPromotionService;
  let appearances: CharacterAppearanceService;
  let characters: CharacterService;

  beforeEach(async () => {
    fixture = await createWritingFixture();
    dataSource = fixture.dataSource;
    characters = new CharacterService(dataSource, new AuditService(dataSource));
    appearances = new CharacterAppearanceService(dataSource);
    promotion = new CharacterPromotionService(characters, appearances, dataSource);
  });

  afterAll(async () => {
    if (fixture) await destroyWritingFixture(fixture);
  });

  async function createNovelWithSnapshot(name: string): Promise<string> {
    const repo = dataSource.getRepository(KnowledgeEntryEntity);
    const id = randomUUID();
    await repo.save(
      repo.create({
        id,
        owner_id: fixture.authorId,
        library_scope: 'global',
        work_id: null,
        entry_type: 'novel',
        type_source: 'manual',
        type_confidence: null,
        title: '流程 B 小说',
        title_key: normalizeTitleKey('流程 B 小说'),
        original_text: '小说原文',
        content_hash: hashContent(`novel-${id}`),
        search_text: '',
        structured: {
          characters: [{ name, description: '快照描述' }],
          plot_lines: [],
          narrative_style: [],
          world_setting: ''
        },
        structure_status: 'ready',
        origin: 'manual',
        version: 1,
        deleted_at: null
      })
    );
    return id;
  }

  async function activeCharacters(): Promise<CharacterEntity[]> {
    return dataSource
      .getRepository(CharacterEntity)
      .find({ where: { work_id: fixture.workId, status: 'active' } });
  }

  it('建档 + 同批写出场：角色行为 detached，不写 linked_character_id', async () => {
    const novelId = await createNovelWithSnapshot('苏清');

    const result = await promotion.createFromAppearance(fixture.authorId, fixture.workId, {
      name: '苏清',
      aliases: ['清儿'],
      source: 'roleMark',
      chapter_id: fixture.chapterId,
      allow_duplicate: false
    });
    expect(result.status).toBe('created');
    expect(result.character_id).toBeTruthy();
    expect(result.appearance_id).toBeTruthy();

    const character = await dataSource
      .getRepository(CharacterEntity)
      .findOneByOrFail({ id: result.character_id as string });
    expect(character.profile_mode).toBe('detached');
    expect(character.source_character_id).toBeNull();

    const appearance = await dataSource
      .getRepository(ChapterCharacterAppearanceEntity)
      .findOneByOrFail({ id: result.appearance_id as string });
    expect(appearance.source).toBe('roleMark');
    expect(appearance.chapter_id).toBe(fixture.chapterId);

    const cast = await appearances.listCast(fixture.authorId, fixture.workId, fixture.chapterId);
    expect(cast.entries.map((entry) => entry.character_id)).toContain(result.character_id);

    // 流程 B 不写小说快照对齐字段
    const novel = await dataSource
      .getRepository(KnowledgeEntryEntity)
      .findOneByOrFail({ id: novelId });
    const snapshot = (novel.structured as { characters: Array<Record<string, unknown>> }).characters[0]!;
    expect(snapshot.linked_character_id).toBeUndefined();
    expect(snapshot.promoted_at).toBeUndefined();
  });

  it('姓名重复命中返回候选，不新建角色', async () => {
    await promotion.createFromAppearance(fixture.authorId, fixture.workId, {
      name: '苏清',
      source: 'manual',
      allow_duplicate: false
    });

    const duplicate = await promotion.createFromAppearance(fixture.authorId, fixture.workId, {
      name: '苏清',
      source: 'manual',
      allow_duplicate: false
    });
    expect(duplicate.status).toBe('duplicate');
    expect(duplicate.character_id).toBeNull();
    expect(duplicate.candidates[0]).toMatchObject({ matched_on: 'name' });
    expect(await activeCharacters()).toHaveLength(1);
  });

  it('别名重复命中返回 alias 候选', async () => {
    await promotion.createFromAppearance(fixture.authorId, fixture.workId, {
      name: '苏清',
      aliases: ['清儿'],
      source: 'manual',
      allow_duplicate: false
    });

    const duplicate = await promotion.createFromAppearance(fixture.authorId, fixture.workId, {
      name: '清儿',
      source: 'manual',
      allow_duplicate: false
    });
    expect(duplicate.status).toBe('duplicate');
    expect(duplicate.candidates[0]).toMatchObject({ matched_on: 'alias' });
  });

  it('allow_duplicate=true 时允许同名不同人建档', async () => {
    await promotion.createFromAppearance(fixture.authorId, fixture.workId, {
      name: '苏清',
      source: 'manual',
      allow_duplicate: false
    });
    const created = await promotion.createFromAppearance(fixture.authorId, fixture.workId, {
      name: '苏清',
      source: 'manual',
      allow_duplicate: true
    });
    expect(created.status).toBe('created');
    expect(await activeCharacters()).toHaveLength(2);
  });

  it('流程 B 可回滚：归档新建角色后不再出现在 active 列表', async () => {
    const created = await promotion.createFromAppearance(fixture.authorId, fixture.workId, {
      name: '苏清',
      source: 'manual',
      allow_duplicate: false
    });
    await characters.archive(fixture.authorId, fixture.workId, created.character_id as string);

    const archived = await dataSource
      .getRepository(CharacterEntity)
      .findOneByOrFail({ id: created.character_id as string });
    expect(archived.status).toBe('archived');
    expect(await activeCharacters()).toHaveLength(0);
  });

  it('章节不属于该作品时 404', async () => {
    await expect(
      promotion.createFromAppearance(fixture.authorId, fixture.workId, {
        name: '苏清',
        source: 'manual',
        chapter_id: randomUUID(),
        allow_duplicate: false
      })
    ).rejects.toMatchObject({ status: 404 });
  });
});
