import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { clearAuthTables, destroyTestDatabase, testDatabaseUrl } from './test-database';

const databaseUrl = testDatabaseUrl();
process.env.NODE_ENV = 'test';
process.env.DATABASE_URL = databaseUrl;

// W17 T06 树可观测性接口集成测试（真实 PostgreSQL）
// 真源：01-产品与设计/剧情强化设计-P1P2.md §4.2 / §4.3 / §七。
// 覆盖：开关默认关 404、体检只读清单、手改状态与清除手改、锚点删除回到未落笔且不被手改覆盖。
describe('plot node health (W17, real PostgreSQL)', () => {
  let app: INestApplication;
  let dataSource: DataSource;
  let migrationDataSource: DataSource;
  let session: { cookie: string; csrf: string; token: string };
  let workId: string;
  let chapterId: string;
  let originalFlag: boolean;

  beforeAll(async () => {
    const [{ AppModule }, { configureApp }, { createDataSource }, { env }] = await Promise.all([
      import('../src/app.module'),
      import('../src/app.setup'),
      import('../src/database/data-source'),
      import('../src/config/env')
    ]);
    originalFlag = env.PLOT_NODE_HEALTH;
    env.PLOT_NODE_HEALTH = true;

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
    env.PLOT_NODE_HEALTH = true;
    await clearAuthTables(dataSource);
    await bootstrap();
  });

  afterAll(async () => {
    const { env } = await import('../src/config/env');
    env.PLOT_NODE_HEALTH = originalFlag;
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
      email: `plot-health-${randomUUID()}@example.com`,
      display_name: 'Health Author',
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
    const created = await new WorkService(dataSource).create(author.id, { title: '树可观测性作品', description: '' });
    workId = created.work.id;
    chapterId = created.first_chapter_id;
    await post(`/api/v1/works/${workId}/plot-tree`, { title: '主线' }).expect(201);
  }

  const get = (url: string) => request(app.getHttpServer()).get(url).set('Cookie', [session.cookie, session.csrf]);
  const post = (url: string, body: Record<string, unknown> = {}) =>
    request(app.getHttpServer())
      .post(url)
      .set('Cookie', [session.cookie, session.csrf])
      .set('x-csrf-token', session.token)
      .send(body);
  const patch = (url: string, body: Record<string, unknown> = {}) =>
    request(app.getHttpServer())
      .patch(url)
      .set('Cookie', [session.cookie, session.csrf])
      .set('x-csrf-token', session.token)
      .send(body);
  const del = (url: string) =>
    request(app.getHttpServer())
      .delete(url)
      .set('Cookie', [session.cookie, session.csrf])
      .set('x-csrf-token', session.token);

  async function createNode(title: string, parentId?: string): Promise<string> {
    const response = await post(`/api/v1/works/${workId}/plot-tree/nodes`, {
      title,
      ...(parentId ? { parent_id: parentId } : {})
    }).expect(201);
    return response.body.data.node.id as string;
  }

  async function setChapterParagraph(pid: string): Promise<void> {
    const { ChapterEntity } = await import('../src/database/chapter.entity');
    await dataSource.getRepository(ChapterEntity).update(
      { id: chapterId },
      {
        document: {
          type: 'doc',
          content: [
            {
              type: 'paragraph',
              attrs: { pid },
              content: [{ type: 'text', text: '正文段落' }]
            }
          ]
        } as never
      }
    );
  }

  it('开关关闭时体检与状态端点 404', async () => {
    const { env } = await import('../src/config/env');
    env.PLOT_NODE_HEALTH = false;
    const nodeId = await createNode('关闭态节点');
    const health = await get(`/api/v1/works/${workId}/plot-tree/health`).expect(404);
    expect(health.body.error.details.code).toBe('PLOT_NODE_HEALTH_DISABLED');
    const status = await patch(`/api/v1/works/${workId}/plot-tree/nodes/${nodeId}/status`, { status: 'written' }).expect(404);
    expect(status.body.error.details.code).toBe('PLOT_NODE_HEALTH_DISABLED');
    env.PLOT_NODE_HEALTH = true;
  });

  it('体检返回孤立节点，只读不推进版本', async () => {
    const root = await createNode('开端');
    await createNode('延续', root);
    await createNode('孤岛');
    const before = await get(`/api/v1/works/${workId}/plot-tree`).expect(200);
    const response = await get(`/api/v1/works/${workId}/plot-tree/health`).expect(200);
    const data = response.body.data;
    expect(data.summary.total).toBe(1);
    expect(data.issues[0]).toMatchObject({ type: 'isolated_node', severity: 'warning' });
    expect(data.issues[0].node_id).toBeTruthy();

    const tree = await get(`/api/v1/works/${workId}/plot-tree`).expect(200);
    expect(tree.body.data.tree.version).toBe(before.body.data.tree.version);
  });

  it('手改状态持久化，清除手改回到推导', async () => {
    const nodeId = await createNode('待定稿');
    const patched = await patch(`/api/v1/works/${workId}/plot-tree/nodes/${nodeId}/status`, { status: 'finalized' }).expect(200);
    expect(patched.body.data.status).toMatchObject({
      node_id: nodeId,
      status: 'finalized',
      derived_status: 'unwritten',
      manual_status: 'finalized',
      source: 'manual'
    });
    expect(patched.body.data.node.status).toBe('finalized');

    const tree = await get(`/api/v1/works/${workId}/plot-tree`).expect(200);
    const node = tree.body.data.nodes.find((item: { id: string }) => item.id === nodeId);
    expect(node).toMatchObject({ status: 'finalized', status_source: 'manual' });

    const reset = await patch(`/api/v1/works/${workId}/plot-tree/nodes/${nodeId}/status`, { status: null }).expect(200);
    expect(reset.body.data.status).toMatchObject({ status: 'unwritten', manual_status: null, source: 'derived' });
  });

  it('锚点删除后节点回到未落笔；手改状态不被推导覆盖', async () => {
    const nodeId = await createNode('第一幕');
    const pid = randomUUID();
    await setChapterParagraph(pid);
    const anchor = await post(`/api/v1/works/${workId}/plot-tree/nodes/${nodeId}/text-anchors`, {
      chapter_id: chapterId,
      paragraph_pid: pid,
      excerpt: '正文段落'
    }).expect(201);
    const anchorId = anchor.body.data.anchor.id as string;

    let tree = await get(`/api/v1/works/${workId}/plot-tree`).expect(200);
    let node = tree.body.data.nodes.find((item: { id: string }) => item.id === nodeId);
    expect(node).toMatchObject({ status: 'written', derived_status: 'written', status_source: 'derived' });

    await patch(`/api/v1/works/${workId}/plot-tree/nodes/${nodeId}/status`, { status: 'finalized' }).expect(200);
    await del(`/api/v1/works/${workId}/plot-tree/nodes/${nodeId}/text-anchors/${anchorId}`).expect(200);

    tree = await get(`/api/v1/works/${workId}/plot-tree`).expect(200);
    node = tree.body.data.nodes.find((item: { id: string }) => item.id === nodeId);
    expect(node).toMatchObject({
      status: 'finalized',
      derived_status: 'unwritten',
      manual_status: 'finalized',
      status_source: 'manual'
    });

    await patch(`/api/v1/works/${workId}/plot-tree/nodes/${nodeId}/status`, { status: null }).expect(200);
    tree = await get(`/api/v1/works/${workId}/plot-tree`).expect(200);
    node = tree.body.data.nodes.find((item: { id: string }) => item.id === nodeId);
    expect(node).toMatchObject({ status: 'unwritten', derived_status: 'unwritten', status_source: 'derived' });
  });
});
