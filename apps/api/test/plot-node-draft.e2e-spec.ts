// W17 T08 节点到正文接口（真实 PostgreSQL）
// 口径（剧情强化设计 §5.2 / §七 回滚）：PLOT_NODE_DRAFT 默认关，关闭时起草与接受端点 404，
// 既有锚点读取路径不变；开启后可创建 scope='chapter' 起草任务，接受路由已注册。
import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { clearAuthTables, destroyTestDatabase, testDatabaseUrl } from './test-database';

const databaseUrl = testDatabaseUrl();
process.env.NODE_ENV = 'test';
process.env.DATABASE_URL = databaseUrl;

describe('plot node draft (W17 T08, real PostgreSQL)', () => {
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
    env.PLOT_NODE_DRAFT = false;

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
    env.PLOT_NODE_DRAFT = false;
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
      email: `plot-draft-e2e-${randomUUID()}@example.com`,
      display_name: 'Plot Draft Author',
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

    const work = await post('/api/v1/works', { title: '起草测试作品', description: '' }).expect(201);
    workId = work.body.data.work.id as string;
    chapterId = work.body.data.first_chapter_id as string;
    await post(`/api/v1/works/${workId}/plot-tree`, { title: '主线' }).expect(201);
    const node = await post(`/api/v1/works/${workId}/plot-tree/nodes`, {
      title: '初遇',
      content: '主角在旅馆初遇线人',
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

  it('关闭态：起草与接受端点 404，锚点读取路径不变', async () => {
    const draft = await post(`/api/v1/works/${workId}/plot-tree/nodes/${nodeId}/draft`, {
      chapter_id: chapterId
    }).expect(404);
    expect(draft.body.error.details.code).toBe('PLOT_NODE_DRAFT_DISABLED');
    await post(`/api/v1/works/${workId}/plot-tree/nodes/${nodeId}/draft/${randomUUID()}/accept`).expect(404);

    const anchors = await get(`/api/v1/works/${workId}/plot-tree/nodes/${nodeId}/text-anchors`).expect(200);
    expect(anchors.body.data.anchors).toEqual([]);
  });

  it('开启态：创建起草任务并校验节点上下文，未知任务接受 404', async () => {
    const { env } = await import('../src/config/env');
    env.PLOT_NODE_DRAFT = true;

    const created = await post(`/api/v1/works/${workId}/plot-tree/nodes/${nodeId}/draft`, {
      chapter_id: chapterId
    }).expect(201);
    const draft = created.body.data.draft;
    expect(draft.node_id).toBe(nodeId);
    expect(draft.chapter_id).toBe(chapterId);
    expect(draft.created).toBe(true);
    expect(draft.context.node_title).toBe('初遇');
    expect(typeof draft.task_id).toBe('string');

    // 同版本重复提交：任务仍在跑返回 409，已出结果返回 200（均不新建任务）
    const repeated = await post(`/api/v1/works/${workId}/plot-tree/nodes/${nodeId}/draft`, {
      chapter_id: chapterId
    });
    expect([200, 409]).toContain(repeated.status);

    await post(`/api/v1/works/${workId}/plot-tree/nodes/${nodeId}/draft/${randomUUID()}/accept`).expect(404);
    await post(`/api/v1/works/${workId}/plot-tree/nodes/${randomUUID()}/draft`, {
      chapter_id: chapterId
    }).expect(404);
  });

  it('开启态：缺少章节或跨作品节点仍按 404 处理', async () => {
    const { env } = await import('../src/config/env');
    env.PLOT_NODE_DRAFT = true;
    await post(`/api/v1/works/${workId}/plot-tree/nodes/${nodeId}/draft`, {
      chapter_id: randomUUID()
    }).expect(404);
    const other = await post('/api/v1/works', { title: '另一个作品', description: '' }).expect(201);
    await post(`/api/v1/works/${other.body.data.work.id}/plot-tree/nodes/${nodeId}/draft`, {
      chapter_id: chapterId
    }).expect(404);
  });

  it('开启态：通用修订面板接受起草结果也回写 draft 锚点（真实容器 ModuleRef 接线）', async () => {
    const [{ env }, { ChapterEntity }, { RevisionSetEntity }, { AiTaskEntity }, { replaceDocumentOperations }] =
      await Promise.all([
        import('../src/config/env'),
        import('../src/database/chapter.entity'),
        import('../src/database/revision-set.entity'),
        import('../src/database/ai-task.entity'),
        import('@storyforge/editor-schema')
      ]);
    env.PLOT_NODE_DRAFT = true;

    const created = await post(`/api/v1/works/${workId}/plot-tree/nodes/${nodeId}/draft`, {
      chapter_id: chapterId
    }).expect(201);
    const taskId = created.body.data.draft.task_id as string;

    // 模拟 worker 产出：用候选文档生成 AI 修订集，并把任务标记为成功
    const chapter = await dataSource.getRepository(ChapterEntity).findOneByOrFail({ id: chapterId });
    const document = chapter.document as { content?: unknown[] };
    const candidate = {
      type: 'doc',
      content: [
        ...(document.content ?? []),
        { type: 'paragraph', content: [{ type: 'text', text: '通用面板接受起草正文。' }] }
      ]
    };
    const steps = replaceDocumentOperations(chapter.document, candidate);
    const revisionSet = await dataSource.getRepository(RevisionSetEntity).save({
      id: randomUUID(),
      chapter_id: chapterId,
      base_version: chapter.version,
      actor_type: 'ai',
      actor_id: null,
      operations: steps.map((step, index) => ({ index, step, status: 'pending' })),
      status: 'pending',
      ai_set: true
    });
    await dataSource.getRepository(AiTaskEntity).update(
      { id: taskId },
      { status: 'succeeded', result_revision_set_id: revisionSet.id }
    );

    // Web「起草本章」接受走通用修订面板端点（非专用 accept 端点）
    await post(`/api/v1/works/${workId}/revision-sets/${revisionSet.id}/operations/0/accept`, {
      decision: 'accept'
    }).expect(200);

    const anchors = await get(`/api/v1/works/${workId}/plot-tree/nodes/${nodeId}/text-anchors`).expect(200);
    expect(anchors.body.data.anchors).toHaveLength(1);
    expect(anchors.body.data.anchors[0].source).toBe('draft');
    expect(anchors.body.data.anchors[0].paragraph_pid).toBeTruthy();
  });
});
