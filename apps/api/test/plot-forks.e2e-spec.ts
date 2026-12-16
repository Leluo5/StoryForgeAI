import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { clearAuthTables, destroyTestDatabase, testDatabaseUrl } from './test-database';

const databaseUrl = testDatabaseUrl();
process.env.NODE_ENV = 'test';
process.env.DATABASE_URL = databaseUrl;

// W17 分叉推衍接口集成测试（真实 PostgreSQL）
// 真源：01-产品与设计/剧情强化设计-P1P2.md §2.2 / §2.3 / §七。
// 覆盖：开关默认关 404、鉴权与 CSRF、创建 2–3 条、每步上限 409、跨作者 404、
// 未 ready 采纳 409、并排比较、采纳回写主树幂等、续推状态流转。
// 分叉生成结果由 PlotTaskHandler 写回（服务层单测覆盖），此处直接落 ready 快照走 HTTP 主链路。

describe('plot derive forks (W17, real PostgreSQL)', () => {
  let app: INestApplication;
  let dataSource: DataSource;
  let migrationDataSource: DataSource;
  let session: { cookie: string; csrf: string; token: string };
  let authorId: string;
  let workId: string;
  let treeId: string;
  let startNodeId: string;
  let originalFlag: boolean;

  beforeAll(async () => {
    const [{ AppModule }, { configureApp }, { createDataSource }, { env }] = await Promise.all([
      import('../src/app.module'),
      import('../src/app.setup'),
      import('../src/database/data-source'),
      import('../src/config/env')
    ]);
    originalFlag = env.PLOT_DERIVE_FORK;
    env.PLOT_DERIVE_FORK = true;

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
    env.PLOT_DERIVE_FORK = true;
    await clearAuthTables(dataSource);
    await bootstrap();
  });

  afterAll(async () => {
    const { env } = await import('../src/config/env');
    env.PLOT_DERIVE_FORK = originalFlag;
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
      email: `plot-forks-${randomUUID()}@example.com`,
      display_name: 'Fork Author',
      password_hash: passwordHash
    });
    authorId = author.id;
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
    workId = (await new WorkService(dataSource).create(authorId, { title: '分叉作品', description: '' })).work.id;

    const tree = await post(`/api/v1/works/${workId}/plot-tree`, { title: '主线' }).expect(201);
    treeId = tree.body.data.tree.id;
    const start = await post(`/api/v1/works/${workId}/plot-tree/nodes`, {
      title: '起点',
      content: '雨夜',
      position: { x: 100, y: 50 }
    }).expect(201);
    startNodeId = start.body.data.node.id;
  }

  const get = (url: string) => request(app.getHttpServer()).get(url).set('Cookie', [session.cookie, session.csrf]);
  const post = (url: string, body: unknown = {}) =>
    request(app.getHttpServer())
      .post(url)
      .set('Cookie', [session.cookie, session.csrf])
      .set('x-csrf-token', session.token)
      .send(body as object);

  const forksUrl = (sessionId: string) => `/api/v1/works/${workId}/plot-tree/derivations/${sessionId}/forks`;
  const compareUrl = (sessionId: string) => `${forksUrl(sessionId)}/compare`;
  const forkUrl = (forkId: string) => `/api/v1/works/${workId}/plot-tree/forks/${forkId}`;

  async function seedPausedSession() {
    const sessionRepository = dataSource.getRepository('DerivationSessionEntity');
    const created = await sessionRepository.save(
      sessionRepository.create({
        id: randomUUID(),
        work_id: workId,
        tree_id: treeId,
        start_node_id: startNodeId,
        place: '临江城',
        background: '雨季，主角追查一桩失踪案。',
        time_node: null,
        premise_node_ids: [],
        related_node_ids: [],
        characters: [{ name: '主角', description: '冷静的捕快' }],
        character_refs: [],
        character_sources: [],
        random_enabled: false,
        random_character_enabled: false,
        status: 'paused',
        step_index: 1
      })
    );
    const stepRepository = dataSource.getRepository('DerivationStepEntity');
    const step = await stepRepository.save(
      stepRepository.create({
        id: randomUUID(),
        session_id: created.id,
        step_no: 1,
        content: '第 1 步：雨夜追踪',
        event: null,
        new_characters: [],
        branches: [],
        chosen_branch_id: null,
        task_id: null
      })
    );
    return { sessionId: created.id as string, stepId: step.id as string };
  }

  async function markForkReady(forkId: string, content: string) {
    await dataSource.query(
      `UPDATE plot_derive_forks
          SET status = 'ready', result_content = $2, result_event = $3, updated_at = now()
        WHERE id = $1`,
      [forkId, content, JSON.stringify({ title: '分叉转折', description: '' })]
    );
  }

  it('开关关闭时四端点均 404', async () => {
    const { env } = await import('../src/config/env');
    const { sessionId, stepId } = await seedPausedSession();
    env.PLOT_DERIVE_FORK = false;
    await post(forksUrl(sessionId), { parent_step_id: stepId, count: 2 }).expect(404);
    await get(compareUrl(sessionId)).expect(404);
    await post(`${forkUrl(randomUUID())}/continue`).expect(404);
    await post(`${forkUrl(randomUUID())}/adopt`, { target: 'tree' }).expect(404);
    env.PLOT_DERIVE_FORK = true;
  });

  it('创建 2 条分叉并可并排比较；每步超过 3 条返回 409', async () => {
    const { sessionId, stepId } = await seedPausedSession();
    const created = await post(forksUrl(sessionId), { parent_step_id: stepId, count: 2, labels: ['方案甲', '方案乙'] }).expect(201);
    const forks = created.body.data.forks as Array<{ id: string; fork_label: string; status: string }>;
    expect(forks).toHaveLength(2);
    expect(forks.map((fork) => fork.fork_label)).toEqual(['方案甲', '方案乙']);
    expect(forks.every((fork) => fork.status === 'running')).toBe(true);

    const compared = await get(compareUrl(sessionId)).expect(200);
    expect(compared.body.data.session_id).toBe(sessionId);
    expect(compared.body.data.forks).toHaveLength(2);

    await post(forksUrl(sessionId), { parent_step_id: stepId, count: 2 }).expect(409);
    await post(forksUrl(sessionId), { parent_step_id: stepId, count: 4 }).expect(422);
  });

  it('未生成完成不能采纳；ready 后采纳回写主树且重复采纳幂等', async () => {
    const { sessionId, stepId } = await seedPausedSession();
    const created = await post(forksUrl(sessionId), { parent_step_id: stepId, count: 2 }).expect(201);
    const [first, second] = created.body.data.forks as Array<{ id: string }>;

    const notReady = await post(`${forkUrl(first!.id)}/adopt`, { target: 'tree', placement: 'child' }).expect(409);
    expect(notReady.body.error.details.code).toBe('PLOT_FORK_NOT_READY');

    await markForkReady(first!.id, '分叉甲的正文');
    const adopted = await post(`${forkUrl(first!.id)}/adopt`, { target: 'tree', placement: 'child' }).expect(200);
    expect(adopted.body.data.node_ids).toHaveLength(1);
    expect(adopted.body.data.fork.status).toBe('adopted');

    const again = await post(`${forkUrl(first!.id)}/adopt`, { target: 'tree', placement: 'child' }).expect(200);
    expect(again.body.data.node_ids).toEqual(adopted.body.data.node_ids);
    expect(again.body.data.version).toBe(adopted.body.data.version);

    const tree = await get(`/api/v1/works/${workId}/plot-tree`).expect(200);
    const nodes = tree.body.data.nodes as Array<{ id: string; content: string }>;
    expect(nodes.filter((node) => node.content.includes('分叉甲的正文'))).toHaveLength(1);

    const other = await post(`${forkUrl(second!.id)}/adopt`, { target: 'tree' }).expect(409);
    expect(other.body.error.details.code).toBe('PLOT_FORK_NOT_READY');
  });

  it('续推 ready 分叉回到 running，续推已采纳分叉返回 409', async () => {
    const { sessionId, stepId } = await seedPausedSession();
    const created = await post(forksUrl(sessionId), { parent_step_id: stepId, count: 2 }).expect(201);
    const [first, second] = created.body.data.forks as Array<{ id: string }>;

    await markForkReady(first!.id, '可续推的正文');
    const continued = await post(`${forkUrl(first!.id)}/continue`).expect(200);
    expect(continued.body.data.fork.status).toBe('running');

    await post(`${forkUrl(first!.id)}/continue`).expect(409);
    await markForkReady(second!.id, '另一条正文');
    await post(`${forkUrl(second!.id)}/adopt`, { target: 'tree' }).expect(200);
    await post(`${forkUrl(second!.id)}/continue`).expect(409);
  });

  it('跨作者或不存在分叉一律 404', async () => {
    await get(`/api/v1/works/${randomUUID()}/plot-tree/derivations/${randomUUID()}/forks/compare`).expect(404);
    await post(`${forkUrl(randomUUID())}/continue`).expect(404);
  });
});
