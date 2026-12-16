import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { clearAuthTables, destroyTestDatabase, testDatabaseUrl } from './test-database';

const databaseUrl = testDatabaseUrl();
process.env.NODE_ENV = 'test';
process.env.DATABASE_URL = databaseUrl;

// W17 T09 开关回滚演练（真实 PostgreSQL）
// 四个开关同时关闭：新增端点一律 404，旧剧情树读写 / 锚点接口保持可用。
// 真源：M3c-8 02-技术方案 §1.3 / §七「开关回滚」、03-任务规划 T09。
describe('plot W17 rollback drill (real PostgreSQL)', () => {
  let app: INestApplication;
  let dataSource: DataSource;
  let migrationDataSource: DataSource;
  let session: { cookie: string; csrf: string; token: string };
  let workId: string;
  let chapterId: string;
  let nodeId: string;
  const originals: Record<string, boolean> = {};

  beforeAll(async () => {
    const [{ AppModule }, { configureApp }, { createDataSource }, { env }] = await Promise.all([
      import('../src/app.module'),
      import('../src/app.setup'),
      import('../src/database/data-source'),
      import('../src/config/env')
    ]);
    for (const key of ['PLOT_DERIVE_FORK', 'PLOT_DIFF_MERGE', 'PLOT_NODE_HEALTH', 'PLOT_NODE_DRAFT']) {
      originals[key] = (env as unknown as Record<string, boolean>)[key]!;
      (env as unknown as Record<string, boolean>)[key] = false;
    }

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
    for (const key of Object.keys(originals)) (env as unknown as Record<string, boolean>)[key] = false;
    await clearAuthTables(dataSource);
    await bootstrap();
  });

  afterAll(async () => {
    const { env } = await import('../src/config/env');
    for (const [key, value] of Object.entries(originals)) {
      (env as unknown as Record<string, boolean>)[key] = value;
    }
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
      email: `plot-rollback-${randomUUID()}@example.com`,
      display_name: 'Rollback Author',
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
    const created = await new WorkService(dataSource).create(author.id, { title: '回滚演练作品', description: '' });
    workId = created.work.id;
    chapterId = created.first_chapter_id;

    await post(`/api/v1/works/${workId}/plot-tree`, { title: '主线' }).expect(201);
    nodeId = (await post(`/api/v1/works/${workId}/plot-tree/nodes`, { title: '开端' }).expect(201)).body.data.node.id;
  }

  const post = (url: string, body: Record<string, unknown> = {}) =>
    request(app.getHttpServer())
      .post(url)
      .set('Cookie', [session.cookie, session.csrf])
      .set('x-csrf-token', session.token)
      .send(body);
  const get = (url: string) => request(app.getHttpServer()).get(url).set('Cookie', [session.cookie, session.csrf]);

  it('四开关关闭：新增端点 404，旧剧情树与锚点接口可用', async () => {
    const disabled = [
      { url: `/api/v1/works/${workId}/plot-tree/derivations/${randomUUID()}/forks/compare`, code: 'PLOT_DERIVE_FORK_DISABLED' },
      { url: `/api/v1/works/${workId}/plot-tree/health`, code: 'PLOT_NODE_HEALTH_DISABLED' }
    ];
    for (const item of disabled) {
      const response = await get(item.url).expect(404);
      expect(response.body.error.details.code).toBe(item.code);
    }

    const diff = await post(`/api/v1/works/${workId}/plot-tree/generate/diff`, {
      from_chapter_id: chapterId,
      to_chapter_id: chapterId
    }).expect(404);
    expect(diff.body.error.details.code).toBe('PLOT_DIFF_DISABLED');

    const draft = await post(`/api/v1/works/${workId}/plot-tree/nodes/${nodeId}/draft`, {
      chapter_id: chapterId
    }).expect(404);
    expect(draft.body.error.details.code).toBe('PLOT_NODE_DRAFT_DISABLED');

    // 旧路径不受开关影响：树读取 / 建节点 / 手工锚点
    await get(`/api/v1/works/${workId}/plot-tree`).expect(200);
    await post(`/api/v1/works/${workId}/plot-tree/nodes`, { title: '关闭态新节点' }).expect(201);

    const pid = randomUUID();
    const { ChapterEntity } = await import('../src/database/chapter.entity');
    await dataSource.getRepository(ChapterEntity).update(
      { id: chapterId },
      {
        document: {
          type: 'doc',
          content: [{ type: 'paragraph', attrs: { pid }, content: [{ type: 'text', text: '正文段落' }] }]
        } as never
      }
    );
    const anchor = await post(`/api/v1/works/${workId}/plot-tree/nodes/${nodeId}/text-anchors`, {
      chapter_id: chapterId,
      paragraph_pid: pid,
      excerpt: '正文段落'
    }).expect(201);
    expect(anchor.body.data.anchor).toMatchObject({ node_id: nodeId, paragraph_pid: pid, source: 'manual' });
  });
});
