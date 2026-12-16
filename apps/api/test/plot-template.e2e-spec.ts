import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { clearAuthTables, destroyTestDatabase, testDatabaseUrl } from './test-database';

const databaseUrl = testDatabaseUrl();
process.env.NODE_ENV = 'test';
process.env.DATABASE_URL = databaseUrl;

// M3c-6 T19 节拍表落树接口集成测试（真实 PostgreSQL）
// 真源：01-产品与设计/节拍表落树设计.md §5.2 / §6 / §10 B-01–B-14、03-任务规划 T19。
// 覆盖：开关与鉴权、非模板条目 400、已有树再新建树 409、新分支与空树两种落点、
// 预览不写树、快照提交、幂等与并发提交、丢弃、过期 410、旧 /generations 隔离、跨作者 404、60 条上限。
// 预览纯规则已由 src/plot/plot-template-preview.test.ts 覆盖；迁移由 plot-template.migration.test.ts 覆盖。

describe('plot template drafts (M3c-6 T19, real PostgreSQL)', () => {
  let app: INestApplication;
  let dataSource: DataSource;
  let migrationDataSource: DataSource;
  let session: { cookie: string; csrf: string; token: string };
  let authorId: string;
  let workId: string;
  let originalFlag: boolean;

  type TestBeat = { name: string; order: number; description: string; purpose?: string };

  const beats: TestBeat[] = [1, 2, 3, 4, 5].map((order) => ({
    name: `节拍${order}`,
    order,
    description: `第 ${order} 拍说明`,
    purpose: `目的${order}`
  }));

  beforeAll(async () => {
    const [{ AppModule }, { configureApp }, { createDataSource }, { env }] = await Promise.all([
      import('../src/app.module'),
      import('../src/app.setup'),
      import('../src/database/data-source'),
      import('../src/config/env')
    ]);
    originalFlag = env.PLOT_TEMPLATE_APPLY;
    env.PLOT_TEMPLATE_APPLY = true;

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
    env.PLOT_TEMPLATE_APPLY = true;
    await clearAuthTables(dataSource);
    await bootstrap();
  });

  afterAll(async () => {
    const { env } = await import('../src/config/env');
    env.PLOT_TEMPLATE_APPLY = originalFlag;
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
      email: `plot-template-${randomUUID()}@example.com`,
      display_name: 'Template Author',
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
    workId = (await new WorkService(dataSource).create(authorId, { title: '模板作品', description: '' })).work.id;
  }

  const get = (url: string) => request(app.getHttpServer()).get(url).set('Cookie', [session.cookie, session.csrf]);
  const post = (url: string, body: unknown = {}) =>
    request(app.getHttpServer())
      .post(url)
      .set('Cookie', [session.cookie, session.csrf])
      .set('x-csrf-token', session.token)
      .send(body as object);

  const draftsUrl = (id = workId) => `/api/v1/works/${id}/plot-tree/template-drafts`;

  async function createEntry(
    options: { type?: string; structureStatus?: string; beats?: TestBeat[]; ownerId?: string } = {}
  ): Promise<string> {
    const { KnowledgeEntryEntity } = await import('../src/database/knowledge-entry.entity');
    const repository = dataSource.getRepository(KnowledgeEntryEntity);
    const title = `英雄之旅-${randomUUID()}`;
    const id = randomUUID();
    const entry = await repository.save(
      repository.create({
        id,
        owner_id: options.ownerId ?? authorId,
        library_scope: 'global',
        work_id: null,
        entry_type: options.type ?? 'plot_template',
        type_source: 'manual',
        title,
        title_key: title.toLowerCase(),
        original_text: '',
        // 全局库按 (owner_id, content_hash) 唯一，逐条生成不同哈希
        content_hash: id.replace(/-/g, '').padEnd(64, '0'),
        search_text: '',
        structured: {
          structure_name: '英雄之旅',
          description: '经典结构',
          beats: options.beats ?? beats
        },
        structure_status: options.structureStatus ?? 'ready'
      })
    );
    return entry.id;
  }

  async function createTreeAndRoot(id = workId): Promise<{ treeId: string; rootId: string }> {
    const tree = await post(`/api/v1/works/${id}/plot-tree`, { title: '主线' }).expect(201);
    const root = await post(`/api/v1/works/${id}/plot-tree/nodes`, {
      title: '开端',
      content: '正文',
      attributes: {},
      position: { x: 0, y: 0 },
      expected_version: tree.body.data.tree.version
    }).expect(201);
    return { treeId: tree.body.data.tree.id as string, rootId: root.body.data.node.id as string };
  }

  it('开关关闭 404；未登录 401；写入缺 CSRF 403', async () => {
    const { env } = await import('../src/config/env');
    const entryId = await createEntry();
    env.PLOT_TEMPLATE_APPLY = false;
    const disabled = await post(draftsUrl(), { entry_id: entryId, target: { mode: 'tree' } }).expect(404);
    expect(disabled.body.error.details.code).toBe('PLOT_TEMPLATE_DISABLED');
    await get(draftsUrl() + '/00000000-0000-4000-8000-000000000000').expect(404);
    env.PLOT_TEMPLATE_APPLY = true;

    await request(app.getHttpServer())
      .post(draftsUrl())
      .send({ entry_id: entryId, target: { mode: 'tree' } })
      .expect(401);
    await request(app.getHttpServer())
      .post(draftsUrl())
      .set('Cookie', [session.cookie, session.csrf])
      .send({ entry_id: entryId, target: { mode: 'tree' } })
      .expect(403);
  });

  it('B-04/B-14：非模板条目 400，其他作者条目 404', async () => {
    const characterEntry = await createEntry({ type: 'character' });
    const badType = await post(draftsUrl(), { entry_id: characterEntry, target: { mode: 'tree' } }).expect(400);
    expect(badType.body.error.details.code).toBe('PLOT_TEMPLATE_ENTRY_TYPE');

    // 其他作者：先建真实作者行，避免 owner_id 外键失败
    const { AuthorEntity } = await import('../src/database/author.entity');
    const stranger = await dataSource.getRepository(AuthorEntity).save({
      email: `template-stranger-${randomUUID()}@example.com`,
      display_name: 'Stranger',
      password_hash: 'x'
    });
    const foreignEntry = await createEntry({ ownerId: stranger.id });
    await post(draftsUrl(), { entry_id: foreignEntry, target: { mode: 'tree' } }).expect(404);
  });

  it('B-05：节拍超过 60 条 400', async () => {
    const many = Array.from({ length: 61 }, (_, index) => ({
      name: `节拍${index + 1}`,
      order: index + 1,
      description: '说明'
    }));
    const entryId = await createEntry({ beats: many });
    const response = await post(draftsUrl(), { entry_id: entryId, target: { mode: 'tree' } }).expect(400);
    expect(response.body.error.details.code).toBe('PLOT_TEMPLATE_BEAT_LIMIT');
  });

  it('B-03：已有树再选新建树 409，不写草稿', async () => {
    const entryId = await createEntry();
    await createTreeAndRoot();
    const response = await post(draftsUrl(), { entry_id: entryId, target: { mode: 'tree' } }).expect(409);
    expect(response.body.error.details.code).toBe('PLOT_TREE_EXISTS');
    const drafts = await dataSource.query(
      `SELECT count(*)::int AS count FROM plot_generation_drafts WHERE work_id = $1 AND source = 'template'`,
      [workId]
    );
    expect(drafts[0].count).toBe(0);
  });

  it('B-01/B-06/B-07：新分支预览不写树，提交按快照生成 3 节点链', async () => {
    const entryId = await createEntry();
    const { treeId, rootId } = await createTreeAndRoot();
    const preview = await post(draftsUrl(), {
      entry_id: entryId,
      target: { mode: 'branch', root_node_id: rootId },
      beat_orders: [1, 2, 3]
    }).expect(201);
    expect(preview.body.data.draft.status).toBe('pending');
    expect(preview.body.data.draft.payload.preview).toHaveLength(3);
    expect(preview.body.data.draft.payload.skipped_orders).toEqual([4, 5]);

    // 预览不写树
    const before = await dataSource.query(`SELECT count(*)::int AS count FROM plot_nodes WHERE tree_id = $1`, [treeId]);
    expect(before[0].count).toBe(1);

    // 预览后模板被改，提交仍用快照
    const { KnowledgeEntryEntity } = await import('../src/database/knowledge-entry.entity');
    await dataSource.getRepository(KnowledgeEntryEntity).update(
      { id: entryId },
      { structured: { structure_name: '改过的模板', description: '', beats: [{ name: '改过', order: 1, description: '' }] } }
    );

    const draftId = preview.body.data.draft.id as string;
    const committed = await post(`${draftsUrl()}/${draftId}/commit`).expect(200);
    expect(committed.body.data.node_ids).toHaveLength(3);
    expect(committed.body.data.branch_id).toBeTruthy();
    expect(committed.body.data.skipped_orders).toEqual([4, 5]);

    const rows = await dataSource.query(
      `SELECT id, parent_id, title, origin, attributes, branch_id FROM plot_nodes
       WHERE tree_id = $1 AND origin = 'template' ORDER BY (attributes->>'beat_order')::int`,
      [treeId]
    );
    expect(rows).toHaveLength(3);
    expect(rows.map((row: { title: string }) => row.title)).toEqual(['节拍1', '节拍2', '节拍3']);
    expect(rows[0].parent_id).toBeNull();
    expect(rows[1].parent_id).toBe(rows[0].id);
    expect(rows[2].parent_id).toBe(rows[1].id);
    expect(Number(rows[0].attributes.beat_order)).toBe(1);
    expect(rows[0].attributes.template_entry_id).toBe(entryId);
    expect(rows[0].branch_id).toBe(committed.body.data.branch_id);
  });

  it('B-02：空树用模板生成树与 5 个节点，根为第 1 节拍', async () => {
    const entryId = await createEntry();
    const preview = await post(draftsUrl(), { entry_id: entryId, target: { mode: 'tree' } }).expect(201);
    const committed = await post(`${draftsUrl()}/${preview.body.data.draft.id}/commit`).expect(200);
    expect(committed.body.data.branch_id).toBeNull();
    expect(committed.body.data.node_ids).toHaveLength(5);

    const trees = await dataSource.query(`SELECT id FROM plot_trees WHERE work_id = $1`, [workId]);
    expect(trees).toHaveLength(1);
    const roots = await dataSource.query(
      `SELECT id FROM plot_nodes WHERE tree_id = $1 AND parent_id IS NULL`,
      [trees[0].id]
    );
    expect(roots).toHaveLength(1);
    expect(roots[0].id).toBe(committed.body.data.node_ids[0]);
  });

  it('B-08/B-12：重复与并发提交返回首次结果，不重复建', async () => {
    const entryId = await createEntry();
    const preview = await post(draftsUrl(), { entry_id: entryId, target: { mode: 'tree' } }).expect(201);
    const url = `${draftsUrl()}/${preview.body.data.draft.id}/commit`;
    const [first, second] = await Promise.all([post(url).expect(200), post(url).expect(200)]);
    expect(second.body.data.node_ids).toEqual(first.body.data.node_ids);
    expect(second.body.data.version).toBe(first.body.data.version);
    const trees = await dataSource.query(`SELECT count(*)::int AS count FROM plot_trees WHERE work_id = $1`, [workId]);
    expect(trees[0].count).toBe(1);
    const nodes = await dataSource.query(
      `SELECT count(*)::int AS count FROM plot_nodes n JOIN plot_trees t ON t.id = n.tree_id WHERE t.work_id = $1`,
      [workId]
    );
    expect(nodes[0].count).toBe(5);
  });

  it('B-09：丢弃草稿不写树，状态 discarded；已提交草稿不能丢弃', async () => {
    const entryId = await createEntry();
    const { treeId } = await createTreeAndRoot();
    const root = await dataSource.query(
      `SELECT id FROM plot_nodes WHERE tree_id = $1 LIMIT 1`,
      [treeId]
    );
    const preview = await post(draftsUrl(), {
      entry_id: entryId,
      target: { mode: 'branch', root_node_id: root[0].id }
    }).expect(201);
    const draftId = preview.body.data.draft.id as string;
    const discarded = await post(`${draftsUrl()}/${draftId}/discard`).expect(200);
    expect(discarded.body.data.draft.status).toBe('discarded');
    const nodes = await dataSource.query(`SELECT count(*)::int AS count FROM plot_nodes WHERE tree_id = $1`, [treeId]);
    expect(nodes[0].count).toBe(1);
    await post(`${draftsUrl()}/${draftId}/commit`).expect(409);
  });

  it('B-10：过期草稿读取与提交均 410', async () => {
    const entryId = await createEntry();
    const preview = await post(draftsUrl(), { entry_id: entryId, target: { mode: 'tree' } }).expect(201);
    const draftId = preview.body.data.draft.id as string;
    await dataSource.query(
      `UPDATE plot_generation_drafts SET created_at = now() - interval '8 days' WHERE id = $1`,
      [draftId]
    );
    await get(`${draftsUrl()}/${draftId}`).expect(410);
    const expired = await post(`${draftsUrl()}/${draftId}/commit`).expect(410);
    expect(expired.body.error.details.code).toBe('PLOT_TEMPLATE_DRAFT_EXPIRED');
  });

  it('B-11：旧 /generations 路径不处理模板草稿', async () => {
    const entryId = await createEntry();
    const preview = await post(draftsUrl(), { entry_id: entryId, target: { mode: 'tree' } }).expect(201);
    const draftId = preview.body.data.draft.id as string;
    await get(`/api/v1/works/${workId}/plot-tree/generations/${draftId}`).expect(404);
    await post(`/api/v1/works/${workId}/plot-tree/generations/${draftId}/commit`, {
      mode: 'append',
      confirm_overwrite: false
    }).expect(404);
  });
});
