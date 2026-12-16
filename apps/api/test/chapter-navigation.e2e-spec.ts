// W21 T09 章节导航四开关灰度矩阵（真实 PostgreSQL）
// 口径（章节导航强化设计 §十 风险与回滚）：CHAPTER_NAV_AGGREGATE / SEARCH / BATCH / LINKAGE
// 默认全关；关闭态端点统一 404（details.code 为开关错误码），任一开启不影响另外三个；
// 既有 /tree 读取路径不变。
import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { clearAuthTables, destroyTestDatabase, testDatabaseUrl } from './test-database';

const databaseUrl = testDatabaseUrl();
process.env.NODE_ENV = 'test';
process.env.DATABASE_URL = databaseUrl;

const SWITCHES = ['CHAPTER_NAV_AGGREGATE', 'CHAPTER_NAV_SEARCH', 'CHAPTER_NAV_BATCH', 'CHAPTER_NAV_LINKAGE'] as const;
type SwitchKey = (typeof SWITCHES)[number];

describe('chapter navigation grayscale switches (W21 T09, real PostgreSQL)', () => {
  let app: INestApplication;
  let dataSource: DataSource;
  let migrationDataSource: DataSource;
  let session: { cookie: string; csrf: string; token: string };
  let workId: string;
  let chapterId: string;

  beforeAll(async () => {
    const [{ AppModule }, { configureApp }, { createDataSource }, { env }] = await Promise.all([
      import('../src/app.module'),
      import('../src/app.setup'),
      import('../src/database/data-source'),
      import('../src/config/env')
    ]);
    for (const key of SWITCHES) env[key] = false;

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
    for (const key of SWITCHES) env[key] = false;
    await clearAuthTables(dataSource);
    await bootstrap();
  });

  afterAll(async () => {
    const { env } = await import('../src/config/env');
    for (const key of SWITCHES) env[key] = false;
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
      email: `chapter-nav-${randomUUID()}@example.com`,
      display_name: 'Chapter Nav Author',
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

    const work = await post('/api/v1/works', { title: '章节导航作品', description: '' }).expect(201);
    workId = work.body.data.work.id as string;
    chapterId = work.body.data.first_chapter_id as string;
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

  const endpoints: Array<{ key: SwitchKey; code: string; call: () => request.Test }> = [
    {
      key: 'CHAPTER_NAV_AGGREGATE',
      code: 'CHAPTER_NAV_DISABLED',
      call: () => get(`/api/v1/works/${workId}/navigation`)
    },
    {
      key: 'CHAPTER_NAV_SEARCH',
      code: 'CHAPTER_NAV_SEARCH_DISABLED',
      call: () => get(`/api/v1/works/${workId}/search?q=${encodeURIComponent('第一章')}`)
    },
    {
      key: 'CHAPTER_NAV_BATCH',
      code: 'CHAPTER_NAV_BATCH_DISABLED',
      call: () => patch(`/api/v1/works/${workId}/chapters/batch`, {
        action: 'rename_sequential',
        ids: [chapterId],
        dry_run: true,
        payload: { start: 1 }
      })
    },
    {
      key: 'CHAPTER_NAV_LINKAGE',
      code: 'CHAPTER_NAV_LINKAGE_DISABLED',
      call: () => get(`/api/v1/works/${workId}/chapters/${chapterId}/context`)
    }
  ];

  it('四开关全关：各端点 404 且给出开关错误码，既有章节树读取正常', async () => {
    for (const endpoint of endpoints) {
      const response = await endpoint.call().expect(404);
      expect(response.body.error.details?.code).toBe(endpoint.code);
    }
    const tree = await get(`/api/v1/works/${workId}/tree`).expect(200);
    expect(tree.body.data.work.id).toBe(workId);
  });

  it('逐个开启：仅该开关端点可用，其余三个保持 404', async () => {
    const { env } = await import('../src/config/env');
    for (const target of SWITCHES) {
      env[target] = true;
      try {
        for (const endpoint of endpoints) {
          const response = await endpoint.call();
          if (endpoint.key === target) {
            expect(response.status).toBe(200);
          } else {
            expect(response.status).toBe(404);
            expect(response.body.error.details?.code).toBe(endpoint.code);
          }
        }
      } finally {
        env[target] = false;
      }
    }
  });

  it('健康度开启后可写章节元信息并出现在导航聚合', async () => {
    const { env } = await import('../src/config/env');
    env.CHAPTER_NAV_AGGREGATE = true;
    const updated = await patch(`/api/v1/works/${workId}/chapters/${chapterId}/meta`, {
      stage: 'revising',
      word_target: 3000
    }).expect(200);
    expect(updated.body.data.stage).toBe('revising');
    expect(updated.body.data.word_target).toBe(3000);
    const navigation = await get(`/api/v1/works/${workId}/navigation`).expect(200);
    const chapter = navigation.body.data.volumes[0].chapters[0];
    expect(chapter.stage).toBe('revising');
    expect(chapter.word_target).toBe(3000);
    expect(chapter.pending).toEqual({ revisions: 0, todos: 0, comments: 0 });
  });
});
