// M3c-9 T05 批量结构操作集成测试（真实 PostgreSQL）
// 真源：docs/01-产品与设计/章节导航强化设计.md §五（批量与结构操作，单请求事务、全成或全败）。
// 覆盖：开关默认关 404 CHAPTER_NAV_BATCH_DISABLED 且单章端点不受影响；开启后重命名按选中顺序落标题；
//       静态段 chapters/batch 不被 chapters/:chapterId 吃掉；跨作品 id 整体 404 且不做部分写入。
import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { chapterBatchResponseSchema } from '@storyforge/contracts';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { clearAuthTables, destroyTestDatabase, testDatabaseUrl } from './test-database';

const databaseUrl = testDatabaseUrl();
process.env.NODE_ENV = 'test';
process.env.DATABASE_URL = databaseUrl;

describe('chapter batch (M3c-9 T05, real PostgreSQL)', () => {
  let app: INestApplication;
  let dataSource: DataSource;
  let migrationDataSource: DataSource;
  let session: { cookie: string; csrf: string; token: string };
  let workId: string;
  let chapterId: string;
  let otherWorkChapterId: string;
  let originalFlag: boolean;

  beforeAll(async () => {
    const [{ AppModule }, { configureApp }, { createDataSource }, { env }] = await Promise.all([
      import('../src/app.module'),
      import('../src/app.setup'),
      import('../src/database/data-source'),
      import('../src/config/env')
    ]);
    originalFlag = env.CHAPTER_NAV_BATCH;
    env.CHAPTER_NAV_BATCH = false;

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
    env.CHAPTER_NAV_BATCH = false;
    await clearAuthTables(dataSource);
    await bootstrap();
  });

  afterAll(async () => {
    const { env } = await import('../src/config/env');
    env.CHAPTER_NAV_BATCH = originalFlag;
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
      email: `chapter-batch-${randomUUID()}@example.com`,
      display_name: 'Batch Author',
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
    const work = await post('/api/v1/works', { title: '批量作品', description: '' }).expect(201);
    workId = work.body.data.work.id as string;
    chapterId = work.body.data.first_chapter_id as string;
    // 同作者另一作品的章节：用于跨作品 id 的整体拒绝（不写入）
    const otherWork = await post('/api/v1/works', { title: '另一作品', description: '' }).expect(201);
    otherWorkChapterId = otherWork.body.data.first_chapter_id as string;
  }

  const get = (url: string) =>
    request(app.getHttpServer()).get(url).set('Cookie', [session.cookie, session.csrf]);
  const post = (url: string, body: unknown = {}) =>
    request(app.getHttpServer())
      .post(url)
      .set('Cookie', [session.cookie, session.csrf])
      .set('x-csrf-token', session.token)
      .send(body as object);
  const patch = (url: string, body: unknown = {}) =>
    request(app.getHttpServer())
      .patch(url)
      .set('Cookie', [session.cookie, session.csrf])
      .set('x-csrf-token', session.token)
      .send(body as object);

  it('开关默认关：批量端点 404 CHAPTER_NAV_BATCH_DISABLED，单章重命名不受影响', async () => {
    const disabled = await patch(`/api/v1/works/${workId}/chapters/batch`, {
      action: 'rename_sequential',
      ids: [chapterId]
    }).expect(404);
    expect(disabled.body.error?.details?.code).toBe('CHAPTER_NAV_BATCH_DISABLED');
    // 关闭态旧路径不变
    await patch(`/api/v1/works/${workId}/chapters/${chapterId}`, { title: '旧端点改名' }).expect(200);
  });

  it('开关开启：批量重命名走静态段路由并按选中顺序落标题', async () => {
    const { env } = await import('../src/config/env');
    env.CHAPTER_NAV_BATCH = true;

    const response = await patch(`/api/v1/works/${workId}/chapters/batch`, {
      action: 'rename_sequential',
      ids: [chapterId],
      payload: { start: 7 }
    }).expect(200);
    const parsed = chapterBatchResponseSchema.parse(response.body.data);
    expect(parsed.updated.map((chapter) => chapter.id)).toEqual([chapterId]);
    expect(parsed.failed).toEqual([]);
    expect(parsed.deleted_ids).toEqual([]);

    const chapter = await get(`/api/v1/works/${workId}/chapters/${chapterId}`).expect(200);
    expect(chapter.body.data.title).toBe('第 7 章');
  });

  it('开关开启：跨作品 id 整体 404，不做部分写入', async () => {
    const { env } = await import('../src/config/env');
    env.CHAPTER_NAV_BATCH = true;

    await patch(`/api/v1/works/${workId}/chapters/batch`, {
      action: 'rename_sequential',
      ids: [chapterId, otherWorkChapterId]
    }).expect(404);

    const chapter = await get(`/api/v1/works/${workId}/chapters/${chapterId}`).expect(200);
    // 作品创建时的默认章名未被批量请求改动（整体回滚）
    expect(chapter.body.data.title).toBe('第一章');
  });
});
