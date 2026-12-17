// W17 T09 剧情四开关灰度矩阵（真实 PostgreSQL）
// 口径（剧情强化设计 §一 约束 / §七 回滚）：PLOT_DERIVE_FORK / PLOT_DIFF_MERGE /
// PLOT_NODE_HEALTH / PLOT_NODE_DRAFT 默认全关；任一开启不影响另外三个的关闭态，
// 关闭态端点统一 404（details.code 为开关对应错误码），既有剧情树读写路径不变。
import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { clearAuthTables, destroyTestDatabase, testDatabaseUrl } from './test-database';

const databaseUrl = testDatabaseUrl();
process.env.NODE_ENV = 'test';
process.env.DATABASE_URL = databaseUrl;

const SWITCHES = ['PLOT_DERIVE_FORK', 'PLOT_DIFF_MERGE', 'PLOT_NODE_HEALTH', 'PLOT_NODE_DRAFT'] as const;
type SwitchKey = (typeof SWITCHES)[number];

describe('plot grayscale switches (W17 T09, real PostgreSQL)', () => {
  let app: INestApplication;
  let dataSource: DataSource;
  let migrationDataSource: DataSource;
  let session: { cookie: string; csrf: string; token: string };
  let workId: string;
  let chapterId: string;
  let nodeId: string;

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
      email: `plot-grayscale-${randomUUID()}@example.com`,
      display_name: 'Plot Grayscale Author',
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

    const work = await post('/api/v1/works', { title: '灰度剧情作品', description: '' }).expect(201);
    workId = work.body.data.work.id as string;
    chapterId = work.body.data.first_chapter_id as string;
    await post(`/api/v1/works/${workId}/plot-tree`, { title: '主线' }).expect(201);
    const node = await post(`/api/v1/works/${workId}/plot-tree/nodes`, {
      title: '初遇',
      content: '主角初遇线人',
      position: { x: 0, y: 0 }
    }).expect(201);
    nodeId = node.body.data.node.id as string;
  }

  const get = (url: string) =>
    request(app.getHttpServer()).get(url).set('Cookie', [session.cookie, session.csrf]);
  const post = (url: string, body: unknown = {}) =>
    request(app.getHttpServer())
      .post(url)
      .set('Cookie', [session.cookie, session.csrf])
      .set('x-csrf-token', session.token)
      .send(body as object);

  /** 四开关各取一个端点：关闭态统一 404 + 开关错误码 */
  const endpoints: Array<{ key: SwitchKey; code: string; call: () => request.Test }> = [
    {
      key: 'PLOT_DERIVE_FORK',
      code: 'PLOT_DERIVE_FORK_DISABLED',
      call: () => get(`/api/v1/works/${workId}/plot-tree/derivations/${randomUUID()}/forks/compare`)
    },
    {
      key: 'PLOT_DIFF_MERGE',
      code: 'PLOT_DIFF_DISABLED',
      call: () => get(`/api/v1/works/${workId}/plot-tree/generate/diff/${randomUUID()}`)
    },
    {
      key: 'PLOT_NODE_HEALTH',
      code: 'PLOT_NODE_HEALTH_DISABLED',
      call: () => get(`/api/v1/works/${workId}/plot-tree/health`)
    },
    {
      key: 'PLOT_NODE_DRAFT',
      code: 'PLOT_NODE_DRAFT_DISABLED',
      call: () => post(`/api/v1/works/${workId}/plot-tree/nodes/${nodeId}/draft/${randomUUID()}/accept`)
    }
  ];

  it('四开关全关：各端点 404 且给出开关错误码，既有剧情树读取正常', async () => {
    for (const endpoint of endpoints) {
      const response = await endpoint.call().expect(404);
      expect(response.body.error.details?.code).toBe(endpoint.code);
    }
    const tree = await get(`/api/v1/works/${workId}/plot-tree`).expect(200);
    expect(tree.body.data.tree.id).toBeTruthy();
    expect(chapterId).toBeTruthy();
  });

  it('逐个开启：仅该开关端点不再返回关闭码，其余三个保持 404', async () => {
    const { env } = await import('../src/config/env');
    for (const target of SWITCHES) {
      env[target] = true;
      try {
        for (const endpoint of endpoints) {
          const response = await endpoint.call();
          if (endpoint.key === target) {
            expect(response.body.error?.details?.code).not.toBe(endpoint.code);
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
});
