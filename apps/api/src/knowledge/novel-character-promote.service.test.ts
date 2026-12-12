import { randomUUID } from 'node:crypto';
import { UnprocessableEntityException } from '@nestjs/common';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import type { DataSource } from 'typeorm';
import { novelCharacterSchema, novelStructuredSchema } from '@storyforge/contracts';
import { KnowledgeEntryEntity } from '../database/knowledge-entry.entity';
import { createWritingFixture, destroyWritingFixture, type WritingFixture } from '../../test/writing-fixture';
import { KnowledgeService, hashContent, normalizeTitleKey } from './knowledge.service';
import { NovelCharacterPromoteService } from './novel-character-promote.service';

// RA-4 T05 流程 A 单测（真实 PostgreSQL）：预览不落库、确认回写、幂等、查重候选、
// link_existing / merge 不覆盖非空值、缺字段 422、删除档案清空 linked_character_id。
const OVERRIDES = {
  identity: '青云城少年',
  personality: ['隐忍', '护短', '谨慎'],
  background:
    '青云城出身的少年，父母早亡，由师父抚养长大。性格隐忍而护短，行事谨慎，擅长在乱世中保全身边的人；为寻找失散的妹妹，他一路北上，逐渐卷入宗门与朝廷的纷争。他随身带着一枚旧玉佩，那是妹妹唯一的信物，也是他在漫长旅途中坚持下去的理由。'
};

const SNAPSHOT = {
  name: '林远',
  description: '青云城少年，性格隐忍护短。',
  relationships: ['苏清：青梅竹马']
};

describe('NovelCharacterPromoteService (真实 PostgreSQL)', () => {
  let fixture: WritingFixture;
  let dataSource: DataSource;
  let service: NovelCharacterPromoteService;

  beforeEach(async () => {
    fixture = await createWritingFixture();
    dataSource = fixture.dataSource;
    service = new NovelCharacterPromoteService(dataSource);
  });

  afterAll(async () => {
    if (fixture) await destroyWritingFixture(fixture);
  });

  async function createNovel(characters: unknown[], title = '测试小说'): Promise<string> {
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
        title,
        title_key: normalizeTitleKey(title),
        original_text: '小说原文',
        content_hash: hashContent(`novel-${id}`),
        search_text: '',
        structured: {
          characters,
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

  async function createCharacterEntry(
    title: string,
    structured: Record<string, unknown> = {}
  ): Promise<string> {
    const repo = dataSource.getRepository(KnowledgeEntryEntity);
    const id = randomUUID();
    await repo.save(
      repo.create({
        id,
        owner_id: fixture.authorId,
        library_scope: 'global',
        work_id: null,
        entry_type: 'character',
        type_source: 'manual',
        type_confidence: null,
        title,
        title_key: normalizeTitleKey(title),
        original_text: `角色档案 ${title}`,
        content_hash: hashContent(`character-${id}`),
        search_text: '',
        structured: { name: title, identity: '', personality: [], background: '', ...structured },
        structure_status: 'ready',
        origin: 'manual',
        version: 1,
        deleted_at: null
      })
    );
    return id;
  }

  async function getNovelStructured(novelId: string): Promise<Record<string, unknown>> {
    const entry = await dataSource
      .getRepository(KnowledgeEntryEntity)
      .findOneByOrFail({ id: novelId });
    return (entry.structured ?? {}) as Record<string, unknown>;
  }

  async function countCharacterEntries(): Promise<number> {
    return dataSource
      .getRepository(KnowledgeEntryEntity)
      .countBy({ owner_id: fixture.authorId, entry_type: 'character' });
  }

  it('预览返回将创建的字段与重名候选，不落库', async () => {
    await createCharacterEntry('林远', { aliases: ['小远'] });
    const novelId = await createNovel([SNAPSHOT]);

    const preview = await service.promote(fixture.authorId, novelId, {
      name: '林远',
      mode: 'create',
      confirm: false
    });

    expect(preview.status).toBe('preview');
    if (preview.status !== 'preview') throw new Error('expected preview');
    expect(preview.fields).toMatchObject({
      name: '林远',
      identity: '',
      personality: [],
      relationships: [{ target: '苏清', relation: '青梅竹马' }]
    });
    expect(preview.missing_fields).toEqual(['identity', 'personality', 'background']);
    expect(preview.candidates).toHaveLength(1);
    expect(preview.candidates[0]).toMatchObject({ matched_on: 'name' });
    expect(preview.current_link).toBeNull();

    // 仅原有 1 条，未新建；小说快照无回写字段
    expect(await countCharacterEntries()).toBe(1);
    const structured = await getNovelStructured(novelId);
    const characters = structured.characters as Array<Record<string, unknown>>;
    expect(characters[0]?.linked_character_id).toBeUndefined();
  });

  it('按 character_index 选中快照，别名命中返回 alias 候选', async () => {
    await createCharacterEntry('沈清', { aliases: ['林远'] });
    const novelId = await createNovel([{ name: '无关角色', description: '' }, SNAPSHOT]);

    const preview = await service.promote(fixture.authorId, novelId, {
      character_index: 1,
      confirm: false
    });
    if (preview.status !== 'preview') throw new Error('expected preview');
    expect(preview.character_index).toBe(1);
    expect(preview.candidates[0]).toMatchObject({ matched_on: 'alias' });
  });

  it('确认后创建 character 条目并回写 linked_character_id / promoted_at', async () => {
    const novelId = await createNovel([SNAPSHOT]);

    const result = await service.promote(fixture.authorId, novelId, {
      name: '林远',
      mode: 'create',
      overrides: OVERRIDES,
      confirm: true
    });
    expect(result.status).toBe('promoted');
    if (result.status !== 'promoted') throw new Error('expected promoted');
    expect(result.created).toBe(true);

    const created = await dataSource
      .getRepository(KnowledgeEntryEntity)
      .findOneByOrFail({ id: result.character_id });
    expect(created.entry_type).toBe('character');
    expect(created.structured).toMatchObject({ name: '林远', identity: '青云城少年' });

    const structured = await getNovelStructured(novelId);
    // 回写后整体结构化仍可解析（novelCharacterSchema .strict() 不拒绝）
    const parsed = novelStructuredSchema.safeParse(structured);
    expect(parsed.success).toBe(true);
    const character = novelCharacterSchema.parse(
      (structured.characters as unknown[])[0]
    );
    expect(character.linked_character_id).toBe(result.character_id);
    expect(character.promoted_at).toBe(result.promoted_at);
  });

  it('重复确认幂等：不重复建档，返回既有链接', async () => {
    const novelId = await createNovel([SNAPSHOT]);
    const first = await service.promote(fixture.authorId, novelId, {
      name: '林远',
      overrides: OVERRIDES,
      confirm: true
    });
    const second = await service.promote(fixture.authorId, novelId, {
      name: '林远',
      overrides: OVERRIDES,
      confirm: true
    });
    if (first.status !== 'promoted' || second.status !== 'promoted') throw new Error('expected promoted');
    expect(second.created).toBe(false);
    expect(second.character_id).toBe(first.character_id);
    expect(await countCharacterEntries()).toBe(1);
  });

  it('link_existing 只回写链接，不修改已有档案', async () => {
    const existingId = await createCharacterEntry('林远', {
      identity: '原有身份',
      personality: ['沉稳', '寡言', '果断'],
      background: '原有背景描述足够长，用于验证关联已有档案时不会被快照覆盖，长度超过一百个字符，确保档案结构保持完整不被流程 A 改写。'
    });
    const novelId = await createNovel([SNAPSHOT]);

    const result = await service.promote(fixture.authorId, novelId, {
      name: '林远',
      mode: 'link_existing',
      existing_character_id: existingId,
      overrides: OVERRIDES,
      confirm: true
    });
    if (result.status !== 'promoted') throw new Error('expected promoted');
    expect(result.created).toBe(false);
    expect(result.character_id).toBe(existingId);

    const entry = await dataSource
      .getRepository(KnowledgeEntryEntity)
      .findOneByOrFail({ id: existingId });
    expect(entry.structured).toMatchObject({ identity: '原有身份' });
    expect(await countCharacterEntries()).toBe(1);
  });

  it('merge 只补空字段，不覆盖已有非空值', async () => {
    const existingId = await createCharacterEntry('林远', {
      identity: '原有身份',
      personality: [],
      background: ''
    });
    const novelId = await createNovel([SNAPSHOT]);

    const result = await service.promote(fixture.authorId, novelId, {
      name: '林远',
      mode: 'merge',
      existing_character_id: existingId,
      overrides: OVERRIDES,
      confirm: true
    });
    if (result.status !== 'promoted') throw new Error('expected promoted');

    const entry = await dataSource
      .getRepository(KnowledgeEntryEntity)
      .findOneByOrFail({ id: existingId });
    const structured = entry.structured as Record<string, unknown>;
    expect(structured.identity).toBe('原有身份');
    expect(structured.personality).toEqual(['隐忍', '护短', '谨慎']);
    expect(structured.background).toBe(OVERRIDES.background);
  });

  it('必填字段缺失时确认落库返回 422，且不回写链接', async () => {
    const novelId = await createNovel([SNAPSHOT]);
    await expect(
      service.promote(fixture.authorId, novelId, { name: '林远', confirm: true })
    ).rejects.toBeInstanceOf(UnprocessableEntityException);

    const structured = await getNovelStructured(novelId);
    expect((structured.characters as Array<Record<string, unknown>>)[0]?.linked_character_id).toBeUndefined();
    expect(await countCharacterEntries()).toBe(0);
  });

  it('删除全局角色档案后清空 novel 快照 linked_character_id / promoted_at', async () => {
    const novelId = await createNovel([SNAPSHOT]);
    const result = await service.promote(fixture.authorId, novelId, {
      name: '林远',
      overrides: OVERRIDES,
      confirm: true
    });
    if (result.status !== 'promoted') throw new Error('expected promoted');

    await new KnowledgeService(dataSource).delete(fixture.authorId, result.character_id);

    const structured = await getNovelStructured(novelId);
    const character = (structured.characters as Array<Record<string, unknown>>)[0]!;
    expect(character.linked_character_id).toBeUndefined();
    expect(character.promoted_at).toBeUndefined();
    expect(novelCharacterSchema.safeParse(character).success).toBe(true);
  });

  it('跨作者作品不可提升（404）', async () => {
    const novelId = await createNovel([SNAPSHOT]);
    await expect(
      service.promote(fixture.otherAuthorId, novelId, { name: '林远', confirm: false })
    ).rejects.toMatchObject({ status: 404 });
  });
});
