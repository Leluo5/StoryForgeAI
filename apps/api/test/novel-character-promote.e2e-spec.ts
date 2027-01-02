import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { DataSource, In } from 'typeorm';
import { clearAuthTables, destroyTestDatabase, testDatabaseUrl } from './test-database';

const databaseUrl = testDatabaseUrl();
process.env.NODE_ENV = 'test';
process.env.DATABASE_URL = databaseUrl;

// RA-4 T05 提升流程 A/B e2e（真实 PostgreSQL，门禁 G3）
// 覆盖：401 未登录、参数 422、流程 A 预览→确认→回写、流程 B 建档与重名候选、
//       删除全局角色档案后 novel 快照 linked_character_id 清空。
const OVERRIDES = {
  identity: '青云城少年',
  personality: ['隐忍', '护短', '谨慎'],
  background:
    '青云城出身的少年，父母早亡，由师父抚养长大。性格隐忍而护短，行事谨慎，擅长在乱世中保全身边的人；为寻找失散的妹妹，他一路北上，逐渐卷入宗门与朝廷的纷争。他随身带着一枚旧玉佩，那是妹妹唯一的信物，也是他在漫长旅途中坚持下去的理由。'
};

describe('novel character promotion API (real PostgreSQL)', () => {
  let app: INestApplication;
  let dataSource: DataSource;
  let migrationDataSource: DataSource;
  let session: { cookie: string; csrf: string; token: string };
  let authorId: string;
  let workId: string;
  let chapterId: string;

  beforeAll(async () => {
    const [{ AppModule }, { configureApp }, { createDataSource }] = await Promise.all([
      import('../src/app.module'),
      import('../src/app.setup'),
      import('../src/database/data-source')
    ]);
    migrationDataSource = createDataSource(databaseUrl);
    if (!migrationDataSource.isInitialized) await migrationDataSource.initialize();
    await migrationDataSource.runMigrations();
    await clearAuthTables(migrationDataSource);

    const module = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = module.createNestApplication();
    configureApp(app);
    await app.init();
    dataSource = module.get(DataSource);
  }, 180_000);

  beforeEach(async () => {
    await clearAuthTables(dataSource);
    await bootstrap();
  }, 180_000);

  afterAll(async () => {
    await app.close();
    await destroyTestDatabase(migrationDataSource);
  });

  async function bootstrap(): Promise<void> {
    const [{ AuthorEntity }, { PasswordService }, { WorkService }] = await Promise.all([
      import('../src/database/author.entity'),
      import('../src/auth/password.service'),
      import('../src/writing/work.service')
    ]);
    const passwordHash = await new PasswordService().hash('correct horse');
    const author = await dataSource.getRepository(AuthorEntity).save({
      email: `novel-promote-${randomUUID()}@example.com`,
      display_name: 'Promotion Author',
      password_hash: passwordHash
    });
    authorId = author.id;

    const login = await request(app.getHttpServer())
      .post('/api/v1/auth/login')
      .send({ email: author.email, password: 'correct horse' })
      .expect(200);
    const cookies = (login.headers['set-cookie'] as unknown as string[]) ?? [];
    session = {
      cookie: cookies.find((c) => c.startsWith('storyforge_session='))!.split(';')[0]!,
      csrf: cookies.find((c) => c.startsWith('storyforge_csrf='))!.split(';')[0]!,
      token: login.body.data.csrf_token as string
    };

    const created = await new WorkService(dataSource).create(authorId, {
      title: '提升作品',
      description: ''
    });
    workId = created.work.id;
    chapterId = created.first_chapter_id;
  }

  const post = (url: string, body: unknown = {}) =>
    request(app.getHttpServer())
      .post(url)
      .set('Cookie', [session.cookie, session.csrf])
      .set('x-csrf-token', session.token)
      .send(body as object);
  const del = (url: string) =>
    request(app.getHttpServer())
      .delete(url)
      .set('Cookie', [session.cookie, session.csrf])
      .set('x-csrf-token', session.token);

  async function createNovel(
    opts: { characters?: unknown[]; scope?: 'global' | 'work'; title?: string } = {}
  ): Promise<string> {
    const { KnowledgeEntryEntity } = await import('../src/database/knowledge-entry.entity');
    const { hashContent, normalizeTitleKey } = await import('../src/knowledge/knowledge.service');
    const repo = dataSource.getRepository(KnowledgeEntryEntity);
    const id = randomUUID();
    const scope = opts.scope ?? 'global';
    const title = opts.title ?? '拆文小说';
    await repo.save(
      repo.create({
        id,
        owner_id: authorId,
        library_scope: scope,
        work_id: scope === 'work' ? workId : null,
        entry_type: 'novel',
        type_source: 'manual',
        type_confidence: null,
        title,
        title_key: normalizeTitleKey(title),
        original_text: '小说原文',
        content_hash: hashContent(`novel-${id}`),
        search_text: '',
        structured: {
          characters: opts.characters ?? [
            { name: '林远', description: '青云城少年', relationships: ['苏清：青梅竹马'] }
          ],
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

  /** 建/复用标签（author 或当前作品域） */
  async function ensureTag(name: string, category: string, domain: 'author' | 'work' = 'author'): Promise<string> {
    const [{ KnowledgeTagEntity }, { tagSlug }] = await Promise.all([
      import('../src/database/knowledge-tag.entity'),
      import('../src/knowledge/tag-domain')
    ]);
    const repo = dataSource.getRepository(KnowledgeTagEntity);
    const where =
      domain === 'work'
        ? { owner_id: authorId, scope: 'work', work_id: workId, slug: tagSlug(name) }
        : { owner_id: authorId, scope: 'author', slug: tagSlug(name) };
    const found = await repo.findOneBy(where);
    if (found) return found.id;
    const saved = await repo.save(
      repo.create({
        id: randomUUID(),
        owner_id: authorId,
        scope: domain,
        work_id: domain === 'work' ? workId : null,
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
    const { KnowledgeEntryTagEntity } = await import('../src/database/knowledge-entry-tag.entity');
    await dataSource.getRepository(KnowledgeEntryTagEntity).insert({ entry_id: entryId, tag_id: tagId });
  }

  async function entryTags(entryId: string): Promise<string[]> {
    const [{ KnowledgeEntryTagEntity }, { KnowledgeTagEntity }] = await Promise.all([
      import('../src/database/knowledge-entry-tag.entity'),
      import('../src/database/knowledge-tag.entity')
    ]);
    const links = await dataSource
      .getRepository(KnowledgeEntryTagEntity)
      .find({ where: { entry_id: entryId } });
    if (links.length === 0) return [];
    const tags = await dataSource
      .getRepository(KnowledgeTagEntity)
      .find({ where: { id: In(links.map((link) => link.tag_id)) } });
    return tags.map((tag) => tag.name).sort();
  }

  async function countEntryTagLinks(entryId: string): Promise<number> {
    const { KnowledgeEntryTagEntity } = await import('../src/database/knowledge-entry-tag.entity');
    return dataSource.getRepository(KnowledgeEntryTagEntity).countBy({ entry_id: entryId });
  }

  async function createExistingCharacter(name: string): Promise<string> {
    const { KnowledgeEntryEntity } = await import('../src/database/knowledge-entry.entity');
    const { hashContent, normalizeTitleKey } = await import('../src/knowledge/knowledge.service');
    const repo = dataSource.getRepository(KnowledgeEntryEntity);
    const id = randomUUID();
    await repo.save(
      repo.create({
        id,
        owner_id: authorId,
        library_scope: 'global',
        work_id: null,
        entry_type: 'character',
        type_source: 'manual',
        type_confidence: null,
        title: name,
        title_key: normalizeTitleKey(name),
        original_text: `已有档案 ${name}`,
        content_hash: hashContent(`character-${id}`),
        search_text: '',
        structured: {
          name,
          identity: '原有身份',
          personality: ['沉稳', '寡言', '果断'],
          background:
            '原有背景描述足够长，用于验证关联与合并时既有标签不会被覆盖，长度超过一百个字符，确保档案结构保持完整不被流程 A 改写。',
          relationships: []
        },
        structure_status: 'ready',
        origin: 'manual',
        version: 1,
        deleted_at: null
      })
    );
    return id;
  }

  async function novelStructured(novelId: string): Promise<Record<string, unknown>> {
    const { KnowledgeEntryEntity } = await import('../src/database/knowledge-entry.entity');
    const entry = await dataSource.getRepository(KnowledgeEntryEntity).findOneByOrFail({ id: novelId });
    return (entry.structured ?? {}) as Record<string, unknown>;
  }

  it('requires session (401) for both promotion endpoints', async () => {
    const novelId = await createNovel();
    await request(app.getHttpServer())
      .post(`/api/v1/knowledge/novels/${novelId}/characters/promote`)
      .send({ name: '林远' })
      .expect(401);
    await request(app.getHttpServer())
      .post(`/api/v1/works/${workId}/characters/appearances`)
      .send({ name: '林远' })
      .expect(401);
  });

  it('preview then confirm promotes snapshot and links knowledge entry', async () => {
    const novelId = await createNovel();

    const preview = await post(`/api/v1/knowledge/novels/${novelId}/characters/promote`, {
      name: '林远',
      confirm: false
    }).expect(200);
    expect(preview.body.data.status).toBe('preview');
    expect(preview.body.data.missing_fields).toEqual(['identity', 'personality', 'background']);

    const promoted = await post(`/api/v1/knowledge/novels/${novelId}/characters/promote`, {
      name: '林远',
      mode: 'create',
      overrides: OVERRIDES,
      confirm: true
    }).expect(200);
    expect(promoted.body.data.status).toBe('promoted');
    expect(promoted.body.data.created).toBe(true);

    const structured = await novelStructured(novelId);
    const character = (structured.characters as Array<Record<string, unknown>>)[0]!;
    expect(character.linked_character_id).toBe(promoted.body.data.character_id);
    expect(typeof character.promoted_at).toBe('string');
  });

  it('flow B creates a detached character and reports duplicate candidates', async () => {
    await post(`/api/v1/works/${workId}/characters/appearances`, {
      name: '苏清',
      aliases: ['清儿'],
      source: 'roleMark',
      chapter_id: chapterId
    }).expect(200);

    const duplicate = await post(`/api/v1/works/${workId}/characters/appearances`, {
      name: '清儿',
      source: 'manual'
    }).expect(200);
    expect(duplicate.body.data.status).toBe('duplicate');
    expect(duplicate.body.data.candidates[0].matched_on).toBe('alias');

    const { CharacterEntity } = await import('../src/database/character.entity');
    const rows = await dataSource
      .getRepository(CharacterEntity)
      .find({ where: { work_id: workId, status: 'active' } });
    expect(rows).toHaveLength(1);
    expect(rows[0]!.profile_mode).toBe('detached');
    expect(rows[0]!.source_character_id).toBeNull();
  });

  it('deleting the promoted archive clears linked_character_id on the novel snapshot', async () => {
    const novelId = await createNovel();
    const promoted = await post(`/api/v1/knowledge/novels/${novelId}/characters/promote`, {
      name: '林远',
      overrides: OVERRIDES,
      confirm: true
    }).expect(200);

    await del(`/api/v1/knowledge/entries/${promoted.body.data.character_id}`).expect(200);

    const structured = await novelStructured(novelId);
    const character = (structured.characters as Array<Record<string, unknown>>)[0]!;
    expect(character.linked_character_id).toBeUndefined();
    expect(character.promoted_at).toBeUndefined();
  });

  it('rejects invalid promotion and appearance payloads with 422', async () => {
    const novelId = await createNovel();
    await post(`/api/v1/knowledge/novels/${novelId}/characters/promote`, {}).expect(422);
    await post(`/api/v1/works/${workId}/characters/appearances`, {
      name: '苏清',
      source: 'semantic'
    }).expect(422);
  });

  // ───────────────────────── D-4 标签携带（卷 R2 第二部） ─────────────────────────

  /** 小说标签集：theme 玄幻 / craft 伏笔 / mood 压抑 / custom 自定义设定 / element 救赎（共现）/ 权谋（不共现） */
  async function attachNovelTagSet(novelId: string, domain: 'author' | 'work'): Promise<void> {
    const seed: Array<[string, string]> = [
      ['玄幻', 'theme'],
      ['伏笔', 'craft'],
      ['压抑', 'mood'],
      ['自定义设定', 'custom'],
      ['救赎', 'element'],
      ['权谋', 'element']
    ];
    for (const [name, category] of seed) {
      await attachTag(novelId, await ensureTag(name, category, domain));
    }
  }

  const TAG_CHARACTER = {
    name: '林远',
    description: '青云城少年，性格隐忍护短；在乱世中寻求救赎。',
    relationships: ['苏清：青梅竹马']
  };

  it('carries entity + theme + element tags and exposes tag_refs (preview does not write)', async () => {
    const novelId = await createNovel({ characters: [TAG_CHARACTER], scope: 'work', title: '标签小说' });
    await attachNovelTagSet(novelId, 'work');

    const preview = await post(`/api/v1/knowledge/novels/${novelId}/characters/promote`, {
      name: '林远'
    }).expect(200);
    expect(preview.body.data.tags).toEqual(['林远', '玄幻', '救赎'].sort());
    expect(preview.body.data.tag_scope).toEqual({ work_id: workId, entity_work_id: workId });
    expect(preview.body.data.tag_refs).toContainEqual({
      slug: '林远',
      name: '林远',
      scope: 'work',
      work_id: workId
    });

    const promoted = await post(`/api/v1/knowledge/novels/${novelId}/characters/promote`, {
      name: '林远',
      mode: 'create',
      overrides: OVERRIDES,
      confirm: true
    }).expect(200);
    expect(promoted.body.data.tags).toEqual(['林远', '玄幻', '救赎'].sort());
    expect(await entryTags(promoted.body.data.character_id)).toEqual(['林远', '玄幻', '救赎'].sort());
    // 未共现的权谋与 craft/mood/custom 不写入
    expect(await entryTags(promoted.body.data.character_id)).not.toContain('权谋');
  });

  it('client tags win and duplicates are written once', async () => {
    const novelId = await createNovel({ characters: [TAG_CHARACTER], scope: 'work', title: '手选小说' });
    await attachNovelTagSet(novelId, 'work');

    const promoted = await post(`/api/v1/knowledge/novels/${novelId}/characters/promote`, {
      name: '林远',
      overrides: OVERRIDES,
      tags: ['玄幻', '玄幻'],
      confirm: true
    }).expect(200);
    expect(promoted.body.data.tags).toEqual(['玄幻']);
    expect(await entryTags(promoted.body.data.character_id)).toEqual(['玄幻']);
    expect(await countEntryTagLinks(promoted.body.data.character_id)).toBe(1);
  });

  it('merge and link_existing union tags without dropping existing ones', async () => {
    for (const mode of ['merge', 'link_existing'] as const) {
      const existingId = await createExistingCharacter('林远');
      await attachTag(existingId, await ensureTag(`旧标签-${mode}`, 'custom'));
      const novelId = await createNovel({
        characters: [TAG_CHARACTER],
        scope: 'work',
        title: `并集小说-${mode}`
      });
      await attachNovelTagSet(novelId, 'work');

      const promoted = await post(`/api/v1/knowledge/novels/${novelId}/characters/promote`, {
        name: '林远',
        mode,
        existing_character_id: existingId,
        overrides: OVERRIDES,
        confirm: true
      }).expect(200);
      expect(promoted.body.data.character_id).toBe(existingId);
      const names = await entryTags(existingId);
      expect(names).toContain(`旧标签-${mode}`);
      expect(names).toEqual(expect.arrayContaining(['林远', '玄幻', '救赎']));
      expect(await countEntryTagLinks(existingId)).toBe(names.length);
    }
  });

  it('idempotent replay does not duplicate tags', async () => {
    const novelId = await createNovel({ characters: [TAG_CHARACTER], scope: 'work', title: '幂等小说' });
    await attachNovelTagSet(novelId, 'work');
    const body = { name: '林远', mode: 'create', overrides: OVERRIDES, confirm: true };

    const first = await post(`/api/v1/knowledge/novels/${novelId}/characters/promote`, body).expect(200);
    const second = await post(`/api/v1/knowledge/novels/${novelId}/characters/promote`, body).expect(200);
    expect(second.body.data.created).toBe(false);
    expect(second.body.data.character_id).toBe(first.body.data.character_id);
    expect(await countEntryTagLinks(first.body.data.character_id)).toBe(3);
    expect(second.body.data.tags).toEqual(first.body.data.tags);
  });

  it('resolves same-slug tags by tag_scope (author vs work domain)', async () => {
    const authorTagId = await ensureTag('玄幻', 'theme', 'author');
    const workTagId = await ensureTag('玄幻', 'theme', 'work');

    const globalNovelId = await createNovel({ characters: [TAG_CHARACTER], title: '全局小说' });
    await attachTag(globalNovelId, authorTagId);
    const globalResult = await post(`/api/v1/knowledge/novels/${globalNovelId}/characters/promote`, {
      name: '林远',
      overrides: OVERRIDES,
      confirm: true
    }).expect(200);
    expect(globalResult.body.data.tag_refs).toContainEqual({
      slug: '玄幻',
      name: '玄幻',
      scope: 'author',
      work_id: null
    });

    const workNovelId = await createNovel({ characters: [TAG_CHARACTER], scope: 'work', title: '作品小说' });
    await attachTag(workNovelId, workTagId);
    const workResult = await post(`/api/v1/knowledge/novels/${workNovelId}/characters/promote`, {
      name: '林远',
      overrides: OVERRIDES,
      confirm: true
    }).expect(200);
    expect(workResult.body.data.tag_refs).toContainEqual({
      slug: '玄幻',
      name: '玄幻',
      scope: 'work',
      work_id: workId
    });
  });

  it('rejects a tag_scope work that does not belong to the author (404)', async () => {
    const novelId = await createNovel({ characters: [TAG_CHARACTER], title: '域校验小说' });
    await post(`/api/v1/knowledge/novels/${novelId}/characters/promote`, {
      name: '林远',
      tag_scope: { work_id: randomUUID() },
      confirm: false
    }).expect(404);
  });

  // ── P0-1 前半「批量」：create 模式批量提升（重名候选标 duplicate 留给单提升） ──

  const BATCH_CHARACTER = '批量角色';

  it('批量预览（confirm=false）：逐项返回字段清单与缺失项，不落库', async () => {
    const novelId = await createNovel({
      characters: [
        { name: BATCH_CHARACTER, description: '批量角色甲', relationships: [] },
        { name: `${BATCH_CHARACTER}乙`, description: '批量角色乙', relationships: [] }
      ],
      title: '批量预览小说'
    });

    const res = await post(`/api/v1/knowledge/novels/${novelId}/characters/promote-batch`, {
      character_indexes: [0, 1],
      confirm: false
    }).expect(200);
    expect(res.body.data.novel_id).toBe(novelId);
    expect(res.body.data.results).toHaveLength(2);
    expect(res.body.data.results[0]).toMatchObject({
      character_index: 0,
      status: 'preview',
      name: BATCH_CHARACTER,
      character_id: null,
      error: null
    });
    expect(res.body.data.results[0].missing_fields).toContain('identity');
    expect(res.body.data.promoted).toBe(0);

    // 未落库：novel 快照无 linked_character_id（未提升时字段不存在或为空）
    const structured = await novelStructured(novelId);
    for (const character of structured.characters as Array<Record<string, unknown>>) {
      expect((character.linked_character_id as string | null | undefined) ?? null).toBeNull();
    }
  });

  it('批量确认：逐项建档 + 回写链接，计数正确且幂等重跑 created=false', async () => {
    const novelId = await createNovel({
      characters: [
        { name: `${BATCH_CHARACTER}甲`, description: '', relationships: [] },
        { name: `${BATCH_CHARACTER}乙`, description: '', relationships: [] }
      ],
      title: '批量确认小说'
    });

    const first = await post(`/api/v1/knowledge/novels/${novelId}/characters/promote-batch`, {
      character_indexes: [0, 1],
      overrides_by_index: { '0': OVERRIDES, '1': OVERRIDES },
      confirm: true
    }).expect(200);
    expect(first.body.data.promoted).toBe(2);
    expect(first.body.data.duplicates).toBe(0);
    for (const result of first.body.data.results) {
      expect(result.status).toBe('promoted');
      expect(result.created).toBe(true);
      expect(result.character_id).not.toBeNull();
    }

    // novel 快照回写链接
    const structured = await novelStructured(novelId);
    for (const character of structured.characters as Array<Record<string, unknown>>) {
      expect(character.linked_character_id).not.toBeNull();
      expect(typeof character.promoted_at).toBe('string');
    }

    // 幂等重跑：created=false，仍计 promoted
    const replay = await post(`/api/v1/knowledge/novels/${novelId}/characters/promote-batch`, {
      character_indexes: [0, 1],
      confirm: true
    }).expect(200);
    expect(replay.body.data.promoted).toBe(2);
    for (const result of replay.body.data.results) {
      expect(result.status).toBe('promoted');
      expect(result.created).toBe(false);
    }
  });

  it('批量确认：重名候选标 duplicate 跳过（不静默建档），其余正常提升', async () => {
    // 先手工提升「林远」为档案，批量再提同一名字 → 命中重名候选
    const novelId = await createNovel({ title: '批量重名小说' });
    const single = await post(`/api/v1/knowledge/novels/${novelId}/characters/promote`, {
      name: '林远',
      mode: 'create',
      overrides: OVERRIDES,
      confirm: true
    }).expect(200);
    expect(single.body.data.status).toBe('promoted');

    // 新小说同含「林远」与「批量新角色」：提升前者 → duplicate；后者 → promoted
    const novel2 = await createNovel({
      characters: [
        { name: '林远', description: '同名角色', relationships: [] },
        { name: `${BATCH_CHARACTER}新`, description: '', relationships: [] }
      ],
      title: '批量重名小说二'
    });
    const res = await post(`/api/v1/knowledge/novels/${novel2}/characters/promote-batch`, {
      character_indexes: [0, 1],
      overrides_by_index: { '1': OVERRIDES },
      confirm: true
    }).expect(200);
    const results = res.body.data.results as Array<{
      character_index: number;
      status: string;
      character_id: string | null;
      created: boolean | null;
      candidates: Array<{ character_id: string; title: string; name: string; matched_on: string }>;
      error: string | null;
    }>;
    const byIndex = new Map(results.map((item) => [item.character_index, item]));
    expect(byIndex.get(0)).toMatchObject({ status: 'duplicate', character_id: null });
    expect(byIndex.get(0)!.candidates.length).toBeGreaterThan(0);
    expect(byIndex.get(1)).toMatchObject({ status: 'promoted', created: true });
    expect(res.body.data.duplicates).toBe(1);
    expect(res.body.data.promoted).toBe(1);
    expect(res.body.data.duplicates).toBe(1);
    expect(res.body.data.promoted).toBe(1);
  });

  it('批量确认：越界索引标 invalid 不中断其余项；重复索引 422', async () => {
    const novelId = await createNovel({
      characters: [{ name: `${BATCH_CHARACTER}独`, description: '', relationships: [] }],
      title: '批量越界小说'
    });
    const res = await post(`/api/v1/knowledge/novels/${novelId}/characters/promote-batch`, {
      character_indexes: [0, 9],
      overrides_by_index: { '0': OVERRIDES },
      confirm: true
    }).expect(200);
    const results = res.body.data.results as Array<{ status: string; error: string | null }>;
    const byStatus = new Map(results.map((item) => [item.status, item]));
    expect(byStatus.get('promoted')).toBeDefined();
    expect(byStatus.get('invalid')!.error).toContain('角色快照不存在');
    expect(res.body.data.promoted).toBe(1);
    expect(res.body.data.invalid).toBe(1);

    await post(`/api/v1/knowledge/novels/${novelId}/characters/promote-batch`, {
      character_indexes: [0, 0]
    }).expect(422);
  });

  it('批量端点要求会话（401）', async () => {
    const novelId = await createNovel({ title: '批量未登录小说' });
    await request(app.getHttpServer())
      .post(`/api/v1/knowledge/novels/${novelId}/characters/promote-batch`)
      .send({ character_indexes: [0] })
      .expect(401);
  });
});
