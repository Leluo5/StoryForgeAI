import { randomUUID } from 'node:crypto';
import { UnprocessableEntityException } from '@nestjs/common';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { In, type DataSource } from 'typeorm';
import { novelCharacterSchema, novelStructuredSchema } from '@storyforge/contracts';
import { KnowledgeEntryEntity } from '../database/knowledge-entry.entity';
import { KnowledgeEntryTagEntity } from '../database/knowledge-entry-tag.entity';
import { KnowledgeTagEntity } from '../database/knowledge-tag.entity';
import { createWritingFixture, destroyWritingFixture, type WritingFixture } from '../../test/writing-fixture';
import { KnowledgeService, hashContent, normalizeTitleKey } from './knowledge.service';
import { NovelCharacterPromoteService } from './novel-character-promote.service';
import { tagSlug } from './tag-domain';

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

// D-4 标签携带用例：描述里出现「救赎」（element 共现命中），未出现「权谋」（只建议不写入）
const TAG_SNAPSHOT = {
  name: '林远',
  description: '青云城少年，性格隐忍护短；在乱世中寻求救赎。',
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

  async function createNovel(
    characters: unknown[],
    title = '测试小说',
    opts: { libraryScope?: 'global' | 'work'; workId?: string | null } = {}
  ): Promise<string> {
    const repo = dataSource.getRepository(KnowledgeEntryEntity);
    const id = randomUUID();
    const libraryScope = opts.libraryScope ?? 'global';
    await repo.save(
      repo.create({
        id,
        owner_id: fixture.authorId,
        library_scope: libraryScope,
        work_id: libraryScope === 'work' ? (opts.workId ?? fixture.workId) : null,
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

  /** 建/复用标签（按域 + slug 唯一），返回标签 id */
  async function ensureTestTag(
    name: string,
    category: string,
    domain: 'author' | 'work' = 'author',
    workId: string | null = null
  ): Promise<string> {
    const repo = dataSource.getRepository(KnowledgeTagEntity);
    const where =
      domain === 'work'
        ? { owner_id: fixture.authorId, scope: 'work', work_id: workId ?? '', slug: tagSlug(name) }
        : { owner_id: fixture.authorId, scope: 'author', slug: tagSlug(name) };
    const found = await repo.findOneBy(where);
    if (found) return found.id;
    const saved = await repo.save(
      repo.create({
        id: randomUUID(),
        owner_id: fixture.authorId,
        scope: domain,
        work_id: domain === 'work' ? (workId ?? '') : null,
        slug: tagSlug(name),
        name,
        category,
        description: null,
        is_system: false,
        is_pinned: false,
        status: 'active',
        merged_into_id: null
      })
    );
    return saved.id;
  }

  async function attachTag(entryId: string, tagId: string): Promise<void> {
    const repo = dataSource.getRepository(KnowledgeEntryTagEntity);
    await repo.insert({ entry_id: entryId, tag_id: tagId });
  }

  async function tagNamesOf(entryId: string): Promise<string[]> {
    const links = await dataSource
      .getRepository(KnowledgeEntryTagEntity)
      .find({ where: { entry_id: entryId } });
    if (links.length === 0) return [];
    const tags = await dataSource
      .getRepository(KnowledgeTagEntity)
      .find({ where: { id: In(links.map((link) => link.tag_id)) } });
    return tags.map((tag) => tag.name).sort();
  }

  async function tagCategoryOf(name: string): Promise<string | undefined> {
    const tag = await dataSource
      .getRepository(KnowledgeTagEntity)
      .findOneBy({ slug: tagSlug(name), name });
    return tag?.category;
  }

  async function countEntryTagLinks(entryId: string): Promise<number> {
    return dataSource.getRepository(KnowledgeEntryTagEntity).countBy({ entry_id: entryId });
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

  // ───────────────────────── D-4 标签携带（卷 R2 第二部） ─────────────────────────

  /** 挂一批 novel 标签：theme / craft / mood / custom / element（element 里救赎与描述共现、权谋不共现） */
  async function attachNovelTagSet(novelId: string, domain: 'author' | 'work' = 'author'): Promise<void> {
    const workId = domain === 'work' ? fixture.workId : null;
    const seed: Array<[string, string]> = [
      ['玄幻', 'theme'],
      ['伏笔', 'craft'],
      ['压抑', 'mood'],
      ['自定义设定', 'custom'],
      ['救赎', 'element'],
      ['权谋', 'element']
    ];
    for (const [name, category] of seed) {
      await attachTag(novelId, await ensureTestTag(name, category, domain, workId));
    }
  }

  it('create 默认携带：角色名 entity + theme 白名单 + element 共现，craft/mood/custom/未共现 element 不继承', async () => {
    const novelId = await createNovel([TAG_SNAPSHOT], '携带小说', { libraryScope: 'work' });
    await attachNovelTagSet(novelId, 'work');

    const preview = await service.promote(fixture.authorId, novelId, { name: '林远', confirm: false });
    if (preview.status !== 'preview') throw new Error('expected preview');
    expect(preview.tags).toEqual(['林远', '玄幻', '救赎'].sort());
    expect(preview.tag_scope).toEqual({ work_id: fixture.workId, entity_work_id: fixture.workId });
    // 预览不建标签、不建标签行
    expect(await dataSource.getRepository(KnowledgeTagEntity).countBy({ name: '林远' })).toBe(0);

    const result = await service.promote(fixture.authorId, novelId, {
      name: '林远',
      overrides: OVERRIDES,
      confirm: true
    });
    if (result.status !== 'promoted') throw new Error('expected promoted');
    expect(result.tags).toEqual(['林远', '玄幻', '救赎'].sort());
    expect(await tagNamesOf(result.character_id)).toEqual(['林远', '玄幻', '救赎'].sort());
    // entity 标签必须落作品域且分类为 entity；theme/element 同域
    const entityRef = result.tag_refs.find((ref) => ref.name === '林远');
    expect(entityRef).toMatchObject({ scope: 'work', work_id: fixture.workId });
    expect(await tagCategoryOf('林远')).toBe('entity');
    // 未共现的权谋与 craft/mood/custom 不写入
    expect(await tagNamesOf(result.character_id)).not.toContain('权谋');
  });

  it('全局 novel（work_id 为空）不自动建 entity，theme/element 落作者域', async () => {
    const novelId = await createNovel([TAG_SNAPSHOT]);
    await attachNovelTagSet(novelId, 'author');

    const result = await service.promote(fixture.authorId, novelId, {
      name: '林远',
      overrides: OVERRIDES,
      confirm: true
    });
    if (result.status !== 'promoted') throw new Error('expected promoted');
    expect(result.tag_scope).toEqual({ work_id: null, entity_work_id: null });
    expect(result.tags).toEqual(['玄幻', '救赎'].sort());
    expect(result.tag_refs.every((ref) => ref.scope === 'author' && ref.work_id === null)).toBe(true);
    expect(await tagNamesOf(result.character_id)).not.toContain('林远');
  });

  it('作品域 / 作者域同名标签按 tag_scope 解析（tag_refs 可区分）', async () => {
    const authorTagId = await ensureTestTag('玄幻', 'theme', 'author');
    const workTagId = await ensureTestTag('玄幻', 'theme', 'work', fixture.workId);

    const globalNovelId = await createNovel([TAG_SNAPSHOT], '全局小说');
    await attachTag(globalNovelId, authorTagId);
    const globalResult = await service.promote(fixture.authorId, globalNovelId, {
      name: '林远',
      overrides: OVERRIDES,
      confirm: true
    });
    if (globalResult.status !== 'promoted') throw new Error('expected promoted');
    expect(globalResult.tag_refs).toContainEqual({
      slug: '玄幻',
      name: '玄幻',
      scope: 'author',
      work_id: null
    });

    const workNovelId = await createNovel([TAG_SNAPSHOT], '作品小说', { libraryScope: 'work' });
    await attachTag(workNovelId, workTagId);
    const workResult = await service.promote(fixture.authorId, workNovelId, {
      name: '林远',
      overrides: OVERRIDES,
      confirm: true
    });
    if (workResult.status !== 'promoted') throw new Error('expected promoted');
    expect(workResult.tag_refs).toContainEqual({
      slug: '玄幻',
      name: '玄幻',
      scope: 'work',
      work_id: fixture.workId
    });
  });

  it('客户端传 tags 时以其为准（去掉预勾选即不写入），重复名称去重', async () => {
    const novelId = await createNovel([TAG_SNAPSHOT], '手选小说', { libraryScope: 'work' });
    await attachNovelTagSet(novelId, 'work');

    const result = await service.promote(fixture.authorId, novelId, {
      name: '林远',
      overrides: OVERRIDES,
      tags: ['玄幻', '玄幻'],
      confirm: true
    });
    if (result.status !== 'promoted') throw new Error('expected promoted');
    expect(result.tags).toEqual(['玄幻']);
    expect(await tagNamesOf(result.character_id)).toEqual(['玄幻']);
    expect(await countEntryTagLinks(result.character_id)).toBe(1);
  });

  it('merge / link_existing 均为并集：保留既有标签并追加携带标签，不重复关联', async () => {
    for (const mode of ['merge', 'link_existing'] as const) {
      const existingId = await createCharacterEntry(`林远-${mode}`, {
        identity: '原有身份',
        personality: ['沉稳', '寡言', '果断'],
        background: '原有背景描述足够长，用于验证关联与合并时既有标签不会被覆盖，长度超过一百个字符，确保档案结构保持完整不被流程 A 改写。'
      });
      await attachTag(existingId, await ensureTestTag(`旧标签-${mode}`, 'custom'));
      const novelId = await createNovel([TAG_SNAPSHOT], `并集小说-${mode}`, { libraryScope: 'work' });
      await attachNovelTagSet(novelId, 'work');

      const result = await service.promote(fixture.authorId, novelId, {
        name: '林远',
        mode,
        existing_character_id: existingId,
        overrides: OVERRIDES,
        confirm: true
      });
      if (result.status !== 'promoted') throw new Error('expected promoted');
      const names = await tagNamesOf(existingId);
      expect(names).toContain(`旧标签-${mode}`);
      expect(names).toEqual(expect.arrayContaining(['林远', '玄幻', '救赎']));
      expect(await countEntryTagLinks(existingId)).toBe(names.length);
    }
  });

  it('幂等回放不重复写标签（标签行与条目关联均不新增）', async () => {
    const novelId = await createNovel([TAG_SNAPSHOT], '幂等小说', { libraryScope: 'work' });
    await attachNovelTagSet(novelId, 'work');
    const input = { name: '林远', overrides: OVERRIDES, confirm: true as const };

    const first = await service.promote(fixture.authorId, novelId, input);
    const second = await service.promote(fixture.authorId, novelId, input);
    if (first.status !== 'promoted' || second.status !== 'promoted') throw new Error('expected promoted');
    expect(second.created).toBe(false);
    expect(second.character_id).toBe(first.character_id);
    expect(await tagNamesOf(first.character_id)).toEqual(['林远', '玄幻', '救赎'].sort());
    expect(await countEntryTagLinks(first.character_id)).toBe(3);
    expect(second.tags).toEqual(first.tags);
    expect(await countCharacterEntries()).toBe(1);
  });

  it('单字角色名不自动建 entity 标签', async () => {
    const novelId = await createNovel([{ name: '王', description: '青云城少年，性格隐忍护短。' }], '单字小说', {
      libraryScope: 'work'
    });
    const result = await service.promote(fixture.authorId, novelId, {
      name: '王',
      overrides: OVERRIDES,
      confirm: true
    });
    if (result.status !== 'promoted') throw new Error('expected promoted');
    expect(result.tags).not.toContain('王');
    expect(await dataSource.getRepository(KnowledgeTagEntity).countBy({ name: '王' })).toBe(0);
  });
});
