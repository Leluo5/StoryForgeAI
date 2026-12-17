// W22 T03/T04 选区实体索引端点（真实 PostgreSQL）
// 覆盖：路由不被 characters/:characterId 抢占、角色索引（别名 + 最近出场）、设定词索引（合并设定集）、
//   阈值随服务端配置下发、跨作者 404、未登录 401。
import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { clearAuthTables, destroyTestDatabase, testDatabaseUrl } from './test-database';

const databaseUrl = testDatabaseUrl();
process.env.NODE_ENV = 'test';
process.env.DATABASE_URL = databaseUrl;

describe('selection entity index endpoints (W22, real PostgreSQL)', () => {
  let app: INestApplication;
  let dataSource: DataSource;
  let migrationDataSource: DataSource;
  let session: { cookie: string; csrf: string; token: string };
  let authorId: string;
  let workId: string;
  let chapterId: string;
  let characterId: string;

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
  });

  beforeEach(async () => {
    await clearAuthTables(dataSource);
    await bootstrap();
  });

  afterAll(async () => {
    await app.close();
    await destroyTestDatabase(migrationDataSource);
  });

  async function bootstrap(): Promise<void> {
    const [{ AuthorEntity }, { PasswordService }] = await Promise.all([
      import('../src/database/author.entity'),
      import('../src/auth/password.service')
    ]);
    const passwordHash = await new PasswordService().hash('correct horse');
    const author = await dataSource.getRepository(AuthorEntity).save({
      email: `selection-index-${randomUUID()}@example.com`,
      display_name: 'Selection Index Author',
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

    const work = await post('/api/v1/works', { title: '选区索引作品', description: '' }).expect(201);
    workId = work.body.data.work.id as string;
    chapterId = work.body.data.first_chapter_id as string;

    characterId = randomUUID();
    await dataSource.query(
      `INSERT INTO characters (id, work_id, name, name_key, identity, status)
       VALUES ($1, $2, '林晚', '林晚', '主角', 'active')`,
      [characterId, workId]
    );
    await dataSource.query(
      `INSERT INTO character_aliases (id, work_id, character_id, alias, alias_key)
       VALUES ($1, $2, $3, '晚晚', '晚晚')`,
      [randomUUID(), workId, characterId]
    );
    await dataSource.query(
      `INSERT INTO chapter_character_appearances (id, work_id, chapter_id, character_id, source, confidence)
       VALUES ($1, $2, $3, $4, 'manual', 1)`,
      [randomUUID(), workId, chapterId, characterId]
    );

    const settingId = randomUUID();
    await dataSource.query(
      `INSERT INTO knowledge_entries
        (id, owner_id, library_scope, work_id, entry_type, type_source, title, title_key,
         original_text, content_hash, search_text, structure_status)
       VALUES ($1, $2, 'work', $3, 'setting', 'manual', '灵力体系', '灵力体系',
               '灵力体系', $4, '灵力体系', 'ready')`,
      [settingId, authorId, workId, randomUUID().replace(/-/g, '').repeat(2).slice(0, 64)]
    );
  }

  const get = (url: string, cookie = [session.cookie, session.csrf]) =>
    request(app.getHttpServer()).get(url).set('Cookie', cookie);
  const post = (url: string, body: unknown = {}) =>
    request(app.getHttpServer())
      .post(url)
      .set('Cookie', [session.cookie, session.csrf])
      .set('x-csrf-token', session.token)
      .send(body as object);

  it('GET /works/:workId/characters/index 不被 :characterId 路由抢占，返回角色 + 别名 + 最近出场', async () => {
    const res = await get(`/api/v1/works/${workId}/characters/index`).expect(200);
    expect(res.body.data.work_id).toBe(workId);
    expect(res.body.data.thresholds).toEqual({ semantic: 0.6, name: 0.7 });
    const hero = res.body.data.characters.find((item: { id: string }) => item.id === characterId);
    expect(hero).toMatchObject({ name: '林晚', identity: '主角', aliases: ['晚晚'] });
    expect(hero.last_appearance).toMatchObject({ chapter_id: chapterId });
  });

  it('GET /works/:workId/knowledge/index 合并知识条目与设定集，阈值可配置', async () => {
    const { env } = await import('../src/config/env');
    const previous = env.SELECTION_SEMANTIC_THRESHOLD;
    env.SELECTION_SEMANTIC_THRESHOLD = 0.45;
    try {
      const res = await get(`/api/v1/works/${workId}/knowledge/index`).expect(200);
      expect(res.body.data.thresholds).toMatchObject({ semantic: 0.45, name: 0.7 });
      expect(res.body.data.entries.map((entry: { title: string }) => entry.title)).toContain('灵力体系');
      expect(
        res.body.data.entries.find((entry: { title: string }) => entry.title === '灵力体系').entry_type
      ).toBe('setting');
    } finally {
      env.SELECTION_SEMANTIC_THRESHOLD = previous;
    }
  });

  it('跨作者访问返回 404；未登录返回 401', async () => {
    const [{ AuthorEntity }, { PasswordService }] = await Promise.all([
      import('../src/database/author.entity'),
      import('../src/auth/password.service')
    ]);
    const other = await dataSource.getRepository(AuthorEntity).save({
      email: `selection-index-other-${randomUUID()}@example.com`,
      display_name: 'Other Author',
      password_hash: await new PasswordService().hash('correct horse')
    });
    const login = await request(app.getHttpServer())
      .post('/api/v1/auth/login')
      .send({ email: other.email, password: 'correct horse' })
      .expect(200);
    const cookies = (login.headers['set-cookie'] as unknown as string[]) ?? [];
    const otherCookie = cookies.find((c) => c.startsWith('storyforge_session='))!.split(';')[0]!;
    const otherCsrf = cookies.find((c) => c.startsWith('storyforge_csrf='))!.split(';')[0]!;

    const res = await get(`/api/v1/works/${workId}/characters/index`, [otherCookie, otherCsrf]).expect(404);
    expect(res.body.error.details.code).toBe('SELECTION_INDEX_WORK_NOT_FOUND');
    await request(app.getHttpServer()).get(`/api/v1/works/${workId}/characters/index`).expect(401);
  });
});
