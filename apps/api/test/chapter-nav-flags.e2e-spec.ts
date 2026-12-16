import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { clearAuthTables, destroyTestDatabase, testDatabaseUrl } from './test-database';

const databaseUrl = testDatabaseUrl();
process.env.NODE_ENV = 'test';
process.env.DATABASE_URL = databaseUrl;

// M3c-9 T09 开关回滚演练（真实 PostgreSQL，待 CI 执行）
// 真源：02-技术方案 §1.3 分片开关与回滚、§六 验收；03-任务规划 T09。
// 口径：每个后端开关关闭 → 新端点 404 且错误码唯一；旧路径（/tree、单章读取与重命名）全程可用；
//       逐片关闭互不影响，同时全关也不影响旧路径。
// 后端开关共三个：CHAPTER_NAV_AGGREGATE（T01/T02/T06 健康度与元信息）、CHAPTER_NAV_SEARCH（T04）、
// CHAPTER_NAV_BATCH（T05）。T07 的 CHAPTER_NAV_LINKAGE 目前未落库（见交付报告缺口）。
describe('chapter navigation flag rollback drill (M3c-9 T09, real PostgreSQL)', () => {
  let app: INestApplication;
  let dataSource: DataSource;
  let migrationDataSource: DataSource;
  let session: { cookie: string; csrf: string; token: string };
  let workId: string;
  let chapterId: string;
  let flags: { AGGREGATE: boolean; SEARCH: boolean; BATCH: boolean };

  beforeAll(async () => {
    const [{ AppModule }, { configureApp }, { createDataSource }, { env }] = await Promise.all([
      import('../src/app.module'),
      import('../src/app.setup'),
      import('../src/database/data-source'),
      import('../src/config/env')
    ]);
    flags = {
      AGGREGATE: env.CHAPTER_NAV_AGGREGATE,
      SEARCH: env.CHAPTER_NAV_SEARCH,
      BATCH: env.CHAPTER_NAV_BATCH
    };
    env.CHAPTER_NAV_AGGREGATE = false;
    env.CHAPTER_NAV_SEARCH = false;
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
    env.CHAPTER_NAV_AGGREGATE = false;
    env.CHAPTER_NAV_SEARCH = false;
    env.CHAPTER_NAV_BATCH = false;
    await clearAuthTables(dataSource);
    await bootstrap();
  });

  afterAll(async () => {
    const { env } = await import('../src/config/env');
    env.CHAPTER_NAV_AGGREGATE = flags.AGGREGATE;
    env.CHAPTER_NAV_SEARCH = flags.SEARCH;
    env.CHAPTER_NAV_BATCH = flags.BATCH;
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
      email: `flag-drill-${randomUUID()}@example.com`,
      display_name: 'Flag Drill',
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
    const created = await new WorkService(dataSource).create(author.id, { title: '回滚演练', description: '' });
    workId = created.work.id;
    chapterId = created.first_chapter_id;
  }

  const get = (url: string) => request(app.getHttpServer()).get(url).set('Cookie', [session.cookie, session.csrf]);
  const patch = (url: string, body: Record<string, unknown> = {}) =>
    request(app.getHttpServer())
      .patch(url)
      .set('Cookie', [session.cookie, session.csrf])
      .set('x-csrf-token', session.token)
      .send(body);
  const setFlags = async (next: { aggregate?: boolean; search?: boolean; batch?: boolean }) => {
    const { env } = await import('../src/config/env');
    if (next.aggregate !== undefined) env.CHAPTER_NAV_AGGREGATE = next.aggregate;
    if (next.search !== undefined) env.CHAPTER_NAV_SEARCH = next.search;
    if (next.batch !== undefined) env.CHAPTER_NAV_BATCH = next.batch;
  };

  /** 旧路径：不依赖任何 M3c-9 开关，必须始终可用 */
  async function expectLegacyPathsAvailable(): Promise<void> {
    await get(`/api/v1/works/${workId}/tree`).expect(200);
    await get(`/api/v1/works/${workId}/chapters/${chapterId}`).expect(200);
    await patch(`/api/v1/works/${workId}/chapters/${chapterId}`, { title: '旧端点改名' }).expect(200);
  }

  it('三开关全关：新端点各自 404 且错误码唯一，旧路径全部可用', async () => {
    const navigation = await get(`/api/v1/works/${workId}/navigation`).expect(404);
    expect(navigation.body.error?.details?.code).toBe('CHAPTER_NAV_DISABLED');
    const stage = await patch(`/api/v1/works/${workId}/chapters/${chapterId}/stage`, { stage: 'revising' }).expect(404);
    expect(stage.body.error?.details?.code).toBe('CHAPTER_NAV_DISABLED');
    const target = await patch(`/api/v1/works/${workId}/chapters/${chapterId}/word-target`, { word_target: 3000 })
      .expect(404);
    expect(target.body.error?.details?.code).toBe('CHAPTER_NAV_DISABLED');

    const search = await get(`/api/v1/works/${workId}/search?q=${encodeURIComponent('雨夜')}`).expect(404);
    expect(search.body.error?.details?.code).toBe('CHAPTER_NAV_SEARCH_DISABLED');

    const batch = await patch(`/api/v1/works/${workId}/chapters/batch`, {
      action: 'rename_sequential',
      ids: [chapterId]
    }).expect(404);
    expect(batch.body.error?.details?.code).toBe('CHAPTER_NAV_BATCH_DISABLED');

    await expectLegacyPathsAvailable();
  });

  it('逐片开启：单开关恢复不影响其他开关的关闭态', async () => {
    await setFlags({ aggregate: true });
    await get(`/api/v1/works/${workId}/navigation`).expect(200);
    await get(`/api/v1/works/${workId}/search?q=${encodeURIComponent('雨夜')}`).expect(404);
    await patch(`/api/v1/works/${workId}/chapters/batch`, {
      action: 'rename_sequential',
      ids: [chapterId]
    }).expect(404);

    await setFlags({ aggregate: false, search: true });
    await get(`/api/v1/works/${workId}/navigation`).expect(404);
    await get(`/api/v1/works/${workId}/search?q=${encodeURIComponent('雨夜')}`).expect(200);
    await patch(`/api/v1/works/${workId}/chapters/batch`, {
      action: 'rename_sequential',
      ids: [chapterId]
    }).expect(404);

    await setFlags({ search: false, batch: true });
    await get(`/api/v1/works/${workId}/search?q=${encodeURIComponent('雨夜')}`).expect(404);
    await patch(`/api/v1/works/${workId}/chapters/batch`, {
      action: 'rename_sequential',
      ids: [chapterId]
    }).expect(200);

    await expectLegacyPathsAvailable();
  });

  it('单开关回滚：先全开可用，再逐个关闭后回到 404 且旧路径无回归', async () => {
    await setFlags({ aggregate: true, search: true, batch: true });
    await get(`/api/v1/works/${workId}/navigation`).expect(200);
    await get(`/api/v1/works/${workId}/search?q=${encodeURIComponent('雨夜')}`).expect(200);
    await patch(`/api/v1/works/${workId}/chapters/batch`, {
      action: 'rename_sequential',
      ids: [chapterId],
      payload: { start: 9 }
    }).expect(200);

    await setFlags({ batch: false });
    const rolledBack = await patch(`/api/v1/works/${workId}/chapters/batch`, {
      action: 'rename_sequential',
      ids: [chapterId]
    }).expect(404);
    expect(rolledBack.body.error?.details?.code).toBe('CHAPTER_NAV_BATCH_DISABLED');
    // 回滚只影响批量：聚合与检索仍可用，单章改名不受影响
    await get(`/api/v1/works/${workId}/navigation`).expect(200);
    await get(`/api/v1/works/${workId}/search?q=${encodeURIComponent('雨夜')}`).expect(200);
    await patch(`/api/v1/works/${workId}/chapters/${chapterId}`, { title: '回滚后改名' }).expect(200);
  });
});
