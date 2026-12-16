import { randomUUID, createHash } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { canonicalizeContent, replaceDocumentOperations } from '@storyforge/editor-schema';
import { clearAuthTables, destroyTestDatabase, testDatabaseUrl } from './test-database';

const databaseUrl = testDatabaseUrl();
process.env.NODE_ENV = 'test';
process.env.DATABASE_URL = databaseUrl;

// W17 T08 节点到正文接口集成测试（真实 PostgreSQL）
// 真源：01-产品与设计/剧情强化设计-P1P2.md §五 / §七。
// 覆盖：开关默认关 404、任务来源字段、接受后建 draft 锚点可跳转、拒绝无副作用、跨作品/不存在节点 404。
// AI 生成结果由测试直接落修订集与任务关联，避免依赖队列 worker。
describe('plot node draft (W17, real PostgreSQL)', () => {
  let app: INestApplication;
  let dataSource: DataSource;
  let migrationDataSource: DataSource;
  let session: { cookie: string; csrf: string; token: string };
  let workId: string;
  let chapterId: string;
  let treeId: string;
  let rootNodeId: string;
  let targetNodeId: string;
  let originalFlag: boolean;

  beforeAll(async () => {
    const [{ AppModule }, { configureApp }, { createDataSource }, { env }] = await Promise.all([
      import('../src/app.module'),
      import('../src/app.setup'),
      import('../src/database/data-source'),
      import('../src/config/env')
    ]);
    originalFlag = env.PLOT_NODE_DRAFT;
    env.PLOT_NODE_DRAFT = true;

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
    env.PLOT_NODE_DRAFT = true;
    await clearAuthTables(dataSource);
    await bootstrap();
  });

  afterAll(async () => {
    const { env } = await import('../src/config/env');
    env.PLOT_NODE_DRAFT = originalFlag;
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
      email: `plot-node-draft-${randomUUID()}@example.com`,
      display_name: 'Draft Author',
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
    const created = await new WorkService(dataSource).create(author.id, { title: '节点起草作品', description: '' });
    workId = created.work.id;
    chapterId = created.first_chapter_id;

    const tree = await post(`/api/v1/works/${workId}/plot-tree`, { title: '主线' }).expect(201);
    treeId = tree.body.data.tree.id;
    rootNodeId = (await post(`/api/v1/works/${workId}/plot-tree/nodes`, {
      title: '开端',
      summary: '接到委托',
      content: '开端正文'
    }).expect(201)).body.data.node.id;
    targetNodeId = (await post(`/api/v1/works/${workId}/plot-tree/nodes`, {
      title: '雨夜追踪',
      summary: '主角追查失踪案',
      content: '节点正文',
      parent_id: rootNodeId
    }).expect(201)).body.data.node.id;
  }

  const post = (url: string, body: Record<string, unknown> = {}) =>
    request(app.getHttpServer())
      .post(url)
      .set('Cookie', [session.cookie, session.csrf])
      .set('x-csrf-token', session.token)
      .send(body);
  const get = (url: string) => request(app.getHttpServer()).get(url).set('Cookie', [session.cookie, session.csrf]);

  const draftUrl = (nodeId: string) => `/api/v1/works/${workId}/plot-tree/nodes/${nodeId}/draft`;
  const anchorsUrl = (nodeId: string) => `/api/v1/works/${workId}/plot-tree/nodes/${nodeId}/text-anchors`;

  function doc(blocks: Array<{ pid: string; text: string }>) {
    return {
      type: 'doc',
      content: blocks.map((block) => ({
        type: 'paragraph',
        attrs: { pid: block.pid },
        content: block.text ? [{ type: 'text', text: block.text }] : []
      }))
    };
  }

  async function setChapterDocument(document: Record<string, unknown>): Promise<void> {
    const { ChapterEntity } = await import('../src/database/chapter.entity');
    await dataSource.getRepository(ChapterEntity).update(
      { id: chapterId },
      {
        document: document as never,
        version: 1,
        content_hash: createHash('sha256').update(canonicalizeContent(document)).digest('hex')
      }
    );
  }

  it('开关关闭时起草端点 404，既有剧情树与锚点接口不受影响', async () => {
    const { env } = await import('../src/config/env');
    env.PLOT_NODE_DRAFT = false;
    const response = await post(draftUrl(targetNodeId), { chapter_id: chapterId }).expect(404);
    expect(response.body.error.details.code).toBe('PLOT_NODE_DRAFT_DISABLED');

    await get(`/api/v1/works/${workId}/plot-tree`).expect(200);
    await post(`/api/v1/works/${workId}/plot-tree/nodes`, { title: '关闭态仍可建节点' }).expect(201);
    env.PLOT_NODE_DRAFT = true;
  });

  it('起草任务写来源节点/版本/前置节点，未接受不写正文', async () => {
    await setChapterDocument(doc([{ pid: 'p1', text: '旧文' }]));
    const before = await get(`/api/v1/works/${workId}/plot-tree`).expect(200);
    const treeVersion = before.body.data.tree.version as number;

    const response = await post(draftUrl(targetNodeId), { chapter_id: chapterId, tool: 'continue' }).expect(201);
    const data = response.body.data;
    expect(data).toMatchObject({
      node_id: targetNodeId,
      chapter_id: chapterId,
      source_node_version: treeVersion
    });
    expect(data.task).toMatchObject({ scope: 'chapter', tool: 'continue', status: 'queued' });
    expect(data.task.input_summary).toMatchObject({
      sourceNodeId: targetNodeId,
      sourceNodeVersion: treeVersion,
      precedingNodeIds: [rootNodeId]
    });

    // 未接受前不产生锚点、不改正文
    const anchors = await get(anchorsUrl(targetNodeId)).expect(200);
    expect(anchors.body.data.anchors ?? anchors.body.data).toEqual([]);
    const { ChapterEntity } = await import('../src/database/chapter.entity');
    const chapter = await dataSource.getRepository(ChapterEntity).findOneByOrFail({ id: chapterId });
    expect(chapter.version).toBe(1);
  });

  it('接受后按变更段落建 draft 锚点，节点状态可跳转', async () => {
    const base = doc([{ pid: 'p1', text: '旧文' }]);
    await setChapterDocument(base);
    const draft = await post(draftUrl(targetNodeId), { chapter_id: chapterId }).expect(201);
    const taskId = draft.body.data.task_id as string;

    // 构造 AI 候选正文与修订集，并把任务关联到修订集（跳过队列 worker）
    const candidate = doc([
      { pid: 'p1', text: '旧文' },
      { pid: 'p2', text: 'AI 起草正文' }
    ]);
    const operations = replaceDocumentOperations(base, candidate);
    const { RevisionSetEntity } = await import('../src/database/revision-set.entity');
    const { AiTaskEntity } = await import('../src/database/ai-task.entity');
    const revisionSet = await dataSource.getRepository(RevisionSetEntity).save(
      dataSource.getRepository(RevisionSetEntity).create({
        id: randomUUID(),
        chapter_id: chapterId,
        base_version: 1,
        actor_type: 'ai',
        actor_id: null,
        operations: operations.map((step, index) => ({ index, step, status: 'pending' })),
        status: 'pending',
        ai_set: true
      })
    );
    await dataSource.getRepository(AiTaskEntity).update(
      { id: taskId },
      { status: 'succeeded', result_revision_set_id: revisionSet.id }
    );

    await post(`/api/v1/works/${workId}/revision-sets/${revisionSet.id}/operations/0/accept`, {
      decision: 'accept'
    }).expect(200);

    const { ChapterEntity } = await import('../src/database/chapter.entity');
    const chapter = await dataSource.getRepository(ChapterEntity).findOneByOrFail({ id: chapterId });
    expect(chapter.version).toBe(2);
    const pids = (chapter.document as { content?: Array<{ attrs?: { pid?: string } }> }).content
      ?.map((block) => block.attrs?.pid)
      .filter((pid): pid is string => typeof pid === 'string');
    expect(pids).toHaveLength(2);

    const anchors = await get(anchorsUrl(targetNodeId)).expect(200);
    const list = anchors.body.data.anchors ?? anchors.body.data;
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({
      node_id: targetNodeId,
      chapter_id: chapterId,
      paragraph_pid: pids![1],
      excerpt: 'AI 起草正文',
      source: 'draft',
      status: 'active'
    });

    const tree = await get(`/api/v1/works/${workId}/plot-tree`).expect(200);
    const node = tree.body.data.nodes.find((item: { id: string }) => item.id === targetNodeId);
    expect(node).toMatchObject({ status: 'written', derived_status: 'written' });
  });

  it('拒绝起草修订不建锚点、不改正文', async () => {
    const base = doc([{ pid: 'p1', text: '旧文' }]);
    await setChapterDocument(base);
    const draft = await post(draftUrl(targetNodeId), { chapter_id: chapterId }).expect(201);
    const taskId = draft.body.data.task_id as string;

    const candidate = doc([{ pid: 'p1', text: '被拒绝的改写' }]);
    const operations = replaceDocumentOperations(base, candidate);
    const { RevisionSetEntity } = await import('../src/database/revision-set.entity');
    const { AiTaskEntity } = await import('../src/database/ai-task.entity');
    const revisionSet = await dataSource.getRepository(RevisionSetEntity).save(
      dataSource.getRepository(RevisionSetEntity).create({
        id: randomUUID(),
        chapter_id: chapterId,
        base_version: 1,
        actor_type: 'ai',
        actor_id: null,
        operations: operations.map((step, index) => ({ index, step, status: 'pending' })),
        status: 'pending',
        ai_set: true
      })
    );
    await dataSource.getRepository(AiTaskEntity).update(
      { id: taskId },
      { status: 'succeeded', result_revision_set_id: revisionSet.id }
    );

    await post(`/api/v1/works/${workId}/revision-sets/${revisionSet.id}/operations/0/reject`, {
      decision: 'reject'
    }).expect(200);

    const anchors = await get(anchorsUrl(targetNodeId)).expect(200);
    expect(anchors.body.data.anchors ?? anchors.body.data).toEqual([]);
    const { ChapterEntity } = await import('../src/database/chapter.entity');
    const chapter = await dataSource.getRepository(ChapterEntity).findOneByOrFail({ id: chapterId });
    expect(chapter.version).toBe(1);
  });

  it('跨作品与不存在节点一律 404', async () => {
    await post(`/api/v1/works/${randomUUID()}/plot-tree/nodes/${targetNodeId}/draft`, {
      chapter_id: chapterId
    }).expect(404);
    await post(draftUrl(randomUUID()), { chapter_id: chapterId }).expect(404);
    await post(draftUrl(targetNodeId), { chapter_id: randomUUID() }).expect(404);
  });
});
