// W25b 三开关灰度矩阵（真实 PostgreSQL）
// 口径（剧情强化设计-2.8至2.13 §一 / §五–§七）：PLOT_ANCHOR_LIFECYCLE / PLOT_DRAFT_TRACE / WORK_BACKUP
// 默认全关；关闭态端点 404（details.code 为开关错误码），任一开启不影响另外两个，既有剧情树读取不变。
import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { clearAuthTables, destroyTestDatabase, testDatabaseUrl } from './test-database';

const databaseUrl = testDatabaseUrl();
process.env.NODE_ENV = 'test';
process.env.DATABASE_URL = databaseUrl;

const SWITCHES = ['PLOT_ANCHOR_LIFECYCLE', 'PLOT_DRAFT_TRACE', 'WORK_BACKUP'] as const;
type SwitchKey = (typeof SWITCHES)[number];

// 分片内 singleFork 串行复用同一 Redis：登录 / 注册的 IP 限流窗口会跨文件累积，
// 文件顺序变化后本文件可能在窗口内触发 429。每个用例前清掉限流键，保证用例独立。
async function clearAuthRateLimit(): Promise<void> {
  const { Redis } = await import('ioredis');
  const redis = new Redis(process.env.REDIS_URL ?? 'redis://127.0.0.1:6380', {
    lazyConnect: true,
    maxRetriesPerRequest: 1
  });
  try {
    await redis.connect();
    const keys = await redis.keys('auth:rate:*');
    if (keys.length > 0) await redis.del(...keys);
  } finally {
    redis.disconnect();
  }
}

describe('W25b grayscale switches (real PostgreSQL)', () => {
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
    await clearAuthRateLimit();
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
      email: `w25b-grayscale-${randomUUID()}@example.com`,
      display_name: 'W25b Grayscale Author',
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
    const work = await request(app.getHttpServer())
      .post('/api/v1/works')
      .set('Cookie', [session.cookie, session.csrf])
      .set('x-csrf-token', session.token)
      .send({ title: 'W25b 灰度作品', description: '' })
      .expect(201);
    workId = work.body.data.work.id as string;
    chapterId = work.body.data.first_chapter_id as string;
    await request(app.getHttpServer())
      .post(`/api/v1/works/${workId}/plot-tree`)
      .set('Cookie', [session.cookie, session.csrf])
      .set('x-csrf-token', session.token)
      .send({ title: '主线' })
      .expect(201);
  }

  const get = (url: string) =>
    request(app.getHttpServer()).get(url).set('Cookie', [session.cookie, session.csrf]);

  const endpoints: Array<{ key: SwitchKey; code: string; call: () => request.Test }> = [
    {
      key: 'PLOT_ANCHOR_LIFECYCLE',
      code: 'PLOT_ANCHOR_LIFECYCLE_DISABLED',
      call: () => get(`/api/v1/works/${workId}/plot-anchors?status=invalid`)
    },
    {
      key: 'PLOT_DRAFT_TRACE',
      code: 'PLOT_DRAFT_TRACE_DISABLED',
      call: () => get(`/api/v1/works/${workId}/chapters/${chapterId}/draft-origins`)
    },
    {
      key: 'WORK_BACKUP',
      code: 'WORK_BACKUP_DISABLED',
      call: () => get(`/api/v1/works/${workId}/backups`)
    }
  ];

  it('三开关全关：各端点 404 且给出开关错误码，既有剧情树读取正常', async () => {
    for (const endpoint of endpoints) {
      const response = await endpoint.call().expect(404);
      expect(response.body.error.details?.code).toBe(endpoint.code);
    }
    const tree = await get(`/api/v1/works/${workId}/plot-tree`).expect(200);
    expect(tree.body.data.tree.id).toBeTruthy();
  });

  it('逐个开启：仅该开关端点可用，其余两个保持 404', async () => {
    const { env } = await import('../src/config/env');
    for (const target of SWITCHES) {
      env[target] = true;
      try {
        const response = await endpoints.find((endpoint) => endpoint.key === target)!.call().expect(200);
        expect(response.body.data).toBeTruthy();
        for (const endpoint of endpoints) {
          if (endpoint.key === target) continue;
          const closed = await endpoint.call().expect(404);
          expect(closed.body.error.details?.code).toBe(endpoint.code);
        }
      } finally {
        env[target] = false;
      }
    }
  });
});
