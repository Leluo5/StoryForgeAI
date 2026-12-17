// M-Ed-6 T03 本章批注聚合端点（真实 PostgreSQL）
// 覆盖：路由可用、默认聚合评论、kinds 过滤、跨作者 404（不泄露存在性）、未登录 401。
import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { clearAuthTables, destroyTestDatabase, testDatabaseUrl } from './test-database';

const databaseUrl = testDatabaseUrl();
process.env.NODE_ENV = 'test';
process.env.DATABASE_URL = databaseUrl;

describe('chapter annotations endpoint (M-Ed-6 T03, real PostgreSQL)', () => {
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
    const author = await dataSource.getRepository(AuthorEntity).save({
      email: `annotation-${randomUUID()}@example.com`,
      display_name: 'Annotation Author',
      password_hash: await new PasswordService().hash('correct horse')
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

    const work = await request(app.getHttpServer())
      .post('/api/v1/works')
      .set('Cookie', [session.cookie, session.csrf])
      .set('x-csrf-token', session.token)
      .send({ title: '批注聚合作品', description: '' })
      .expect(201);
    workId = work.body.data.work.id as string;
    chapterId = work.body.data.first_chapter_id as string;

    await dataSource.query(
      `INSERT INTO comment_threads (id, chapter_id, anchor, content, author_id, status, anchor_status)
       VALUES ($1, $2, $3, '这里需要展开', $4, 'open', 'attached')`,
      [
        randomUUID(),
        chapterId,
        {
          start: 1,
          end: 5,
          original_text: '第一段',
          before_text: '',
          after_text: '',
          version: 0
        },
        authorId
      ]
    );
  }

  const get = (url: string, cookie = [session.cookie, session.csrf]) =>
    request(app.getHttpServer()).get(url).set('Cookie', cookie);

  it('GET 本章批注：默认返回评论，包含 chapter_version 与 partial/truncated', async () => {
    const res = await get(`/api/v1/works/${workId}/chapters/${chapterId}/annotations`).expect(200);
    expect(res.body.data.chapter_id).toBe(chapterId);
    expect(res.body.data.chapter_version).toBe(0);
    expect(res.body.data.partial).toBe(false);
    expect(res.body.data.truncated).toBe(false);
    expect(res.body.data.annotations).toHaveLength(1);
    expect(res.body.data.annotations[0]).toMatchObject({
      kind: 'comment',
      state: 'active',
      anchor: { type: 'range', offsetBase: 'doc', start: 1, end: 5, quote: '第一段' },
      source: { type: 'comment_thread', status: 'open' }
    });
  });

  it('kinds 过滤：请求未命中的类型返回空数组', async () => {
    const res = await get(
      `/api/v1/works/${workId}/chapters/${chapterId}/annotations?kinds=knowledge_citation`
    ).expect(200);
    expect(res.body.data.annotations).toEqual([]);
    expect(res.body.data.partial).toBe(false);
  });

  it('跨作者 404 且不泄露存在性；未登录 401', async () => {
    const [{ AuthorEntity }, { PasswordService }] = await Promise.all([
      import('../src/database/author.entity'),
      import('../src/auth/password.service')
    ]);
    const other = await dataSource.getRepository(AuthorEntity).save({
      email: `annotation-other-${randomUUID()}@example.com`,
      display_name: 'Other',
      password_hash: await new PasswordService().hash('correct horse')
    });
    const login = await request(app.getHttpServer())
      .post('/api/v1/auth/login')
      .send({ email: other.email, password: 'correct horse' })
      .expect(200);
    const cookies = (login.headers['set-cookie'] as unknown as string[]) ?? [];
    const otherCookie = cookies.find((c) => c.startsWith('storyforge_session='))!.split(';')[0]!;
    const otherCsrf = cookies.find((c) => c.startsWith('storyforge_csrf='))!.split(';')[0]!;

    const res = await get(`/api/v1/works/${workId}/chapters/${chapterId}/annotations`, [
      otherCookie,
      otherCsrf
    ]).expect(404);
    expect(res.body.error.details.code).toBe('ANNOTATION_CHAPTER_NOT_FOUND');
    await request(app.getHttpServer())
      .get(`/api/v1/works/${workId}/chapters/${chapterId}/annotations`)
      .expect(401);
  });
});
