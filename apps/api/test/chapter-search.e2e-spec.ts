// M3c-9 T04 正文检索集成测试（真实 PostgreSQL）
// 真源：docs/01-产品与设计/章节导航强化设计.md §四（树内搜索）、§2.2（分组命中与偏移）。
// 覆盖：开关默认关 404 CHAPTER_NAV_SEARCH_DISABLED、开启后标题/正文分组命中（含片段、偏移、段落 pid）、
//       无结果返回空分组、limit 越界与缺 q 由 ZodValidationPipe 统一 422。
import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { chapterSearchResponseSchema } from '@storyforge/contracts';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { clearAuthTables, destroyTestDatabase, testDatabaseUrl } from './test-database';

const databaseUrl = testDatabaseUrl();
process.env.NODE_ENV = 'test';
process.env.DATABASE_URL = databaseUrl;

describe('chapter search (M3c-9 T04, real PostgreSQL)', () => {
  let app: INestApplication;
  let dataSource: DataSource;
  let migrationDataSource: DataSource;
  let session: { cookie: string; csrf: string; token: string };
  let workId: string;
  let chapterId: string;
  let paragraphPid: string;
  let originalFlag: boolean;

  beforeAll(async () => {
    const [{ AppModule }, { configureApp }, { createDataSource }, { env }] = await Promise.all([
      import('../src/app.module'),
      import('../src/app.setup'),
      import('../src/database/data-source'),
      import('../src/config/env')
    ]);
    originalFlag = env.CHAPTER_NAV_SEARCH;
    env.CHAPTER_NAV_SEARCH = false;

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
    const { env } = await import('../src/config/env');
    env.CHAPTER_NAV_SEARCH = false;
    await clearAuthTables(dataSource);
    await bootstrap();
  });

  afterAll(async () => {
    const { env } = await import('../src/config/env');
    env.CHAPTER_NAV_SEARCH = originalFlag;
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
      email: `chapter-search-${randomUUID()}@example.com`,
      display_name: 'Search Author',
      password_hash: passwordHash
    });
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
    const created = await post('/api/v1/works', { title: '检索作品', description: '' }).expect(201);
    workId = created.body.data.work.id as string;
    chapterId = created.body.data.first_chapter_id as string;
    // 正文检索读 chapters.search_text（会话保存时维护），夹具同时写 document 与 search_text
    paragraphPid = randomUUID();
    await dataSource.query(
      'UPDATE chapters SET document = $2::jsonb, search_text = $3 WHERE id = $1',
      [
        chapterId,
        JSON.stringify({
          type: 'doc',
          content: [
            {
              type: 'paragraph',
              attrs: { pid: paragraphPid },
              content: [{ type: 'text', text: '推门走进雨夜' }]
            }
          ]
        }),
        '推门走进雨夜'
      ]
    );
  }

  const get = (url: string) =>
    request(app.getHttpServer()).get(url).set('Cookie', [session.cookie, session.csrf]);
  const post = (url: string, body: unknown = {}) =>
    request(app.getHttpServer())
      .post(url)
      .set('Cookie', [session.cookie, session.csrf])
      .set('x-csrf-token', session.token)
      .send(body as object);

  it('开关默认关：检索端点 404 CHAPTER_NAV_SEARCH_DISABLED，/tree 不受影响', async () => {
    const disabled = await get(`/api/v1/works/${workId}/search?q=${encodeURIComponent('雨夜')}`).expect(404);
    expect(disabled.body.error?.details?.code).toBe('CHAPTER_NAV_SEARCH_DISABLED');
    await get(`/api/v1/works/${workId}/tree`).expect(200);
  });

  it('开关开启：正文命中带片段、偏移与段落 pid，响应符合契约', async () => {
    const { env } = await import('../src/config/env');
    env.CHAPTER_NAV_SEARCH = true;

    const response = await get(`/api/v1/works/${workId}/search?q=${encodeURIComponent('雨夜')}`).expect(200);
    const parsed = chapterSearchResponseSchema.parse(response.body.data);
    expect(parsed.query).toBe('雨夜');
    expect(parsed.titles).toEqual([]);
    expect(parsed.body).toHaveLength(1);
    expect(parsed.body[0]).toMatchObject({ id: chapterId, offset: 4, paragraph_pid: paragraphPid });
    expect(parsed.body[0]?.snippet).toContain('雨夜');
    expect(parsed.truncated).toEqual({ titles: false, body: false });
  });

  it('开关开启：无结果返回空分组；limit 越界与缺 q 由契约层 422', async () => {
    const { env } = await import('../src/config/env');
    env.CHAPTER_NAV_SEARCH = true;

    const empty = await get(`/api/v1/works/${workId}/search?q=${encodeURIComponent('不存在的词')}`).expect(200);
    expect(empty.body.data).toMatchObject({ titles: [], body: [] });
    // 契约校验失败统一由 ZodValidationPipe 返回 422
    await get(`/api/v1/works/${workId}/search?q=${encodeURIComponent('雨夜')}&limit=51`).expect(422);
    await get(`/api/v1/works/${workId}/search`).expect(422);
  });
});
