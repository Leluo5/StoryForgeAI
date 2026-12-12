import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { DataSource } from 'typeorm';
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

  async function createNovel(): Promise<string> {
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
        entry_type: 'novel',
        type_source: 'manual',
        type_confidence: null,
        title: '拆文小说',
        title_key: normalizeTitleKey('拆文小说'),
        original_text: '小说原文',
        content_hash: hashContent(`novel-${id}`),
        search_text: '',
        structured: {
          characters: [{ name: '林远', description: '青云城少年', relationships: ['苏清：青梅竹马'] }],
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
});
