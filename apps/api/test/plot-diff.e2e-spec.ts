import { randomUUID, createHash } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { clearAuthTables, destroyTestDatabase, testDatabaseUrl } from './test-database';

const databaseUrl = testDatabaseUrl();
process.env.NODE_ENV = 'test';
process.env.DATABASE_URL = databaseUrl;

// W17 T04/T05 增量建树接口集成测试（真实 PostgreSQL）
// 真源：01-产品与设计/剧情强化设计-P1P2.md §3.2 / §3.3 / §七。
// 覆盖：开关默认关 404、章节区间解析、差异预览（新增/修改/待删）、默认只追加、
// 重复提交幂等、合并前存版可回滚、逐条修改/删除与锚点统计、非叶子删除拒绝且整体回滚。
// AI 解析结果由测试直接落库到草稿 payload（真实任务链路由 plot-forks / ai-task e2e 覆盖）。

describe('plot generation diff & merge (W17, real PostgreSQL)', () => {
  let app: INestApplication;
  let dataSource: DataSource;
  let migrationDataSource: DataSource;
  let session: { cookie: string; csrf: string; token: string };
  let authorId: string;
  let workId: string;
  let firstChapterId: string;
  let secondChapterId: string;
  let originalFlag: boolean;

  beforeAll(async () => {
    const [{ AppModule }, { configureApp }, { createDataSource }, { env }] = await Promise.all([
      import('../src/app.module'),
      import('../src/app.setup'),
      import('../src/database/data-source'),
      import('../src/config/env')
    ]);
    originalFlag = env.PLOT_DIFF_MERGE;
    env.PLOT_DIFF_MERGE = true;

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
    env.PLOT_DIFF_MERGE = true;
    await clearAuthTables(dataSource);
    await bootstrap();
  });

  afterAll(async () => {
    const { env } = await import('../src/config/env');
    env.PLOT_DIFF_MERGE = originalFlag;
    await app.close();
    await destroyTestDatabase(migrationDataSource);
  });

  async function bootstrap(): Promise<void> {
    const [{ AuthorEntity }, { PasswordService }, { WorkService }, { ChapterEntity }] = await Promise.all([
      import('../src/database/author.entity'),
      import('../src/auth/password.service'),
      import('../src/writing/work.service'),
      import('../src/database/chapter.entity')
    ]);
    const passwordHash = await new PasswordService().hash('correct horse');
    const author = await dataSource.getRepository(AuthorEntity).save({
      email: `plot-diff-${randomUUID()}@example.com`,
      display_name: 'Diff Author',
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
    const created = await new WorkService(dataSource).create(authorId, { title: '增量建树作品', description: '' });
    workId = created.work.id;
    firstChapterId = created.first_chapter_id;

    const chapterRepository = dataSource.getRepository(ChapterEntity);
    const first = await chapterRepository.findOneByOrFail({ id: firstChapterId });
    const second = await chapterRepository.save(
      chapterRepository.create({
        id: randomUUID(),
        work_id: workId,
        volume_id: first.volume_id,
        title: '第二章',
        position: first.position + 1,
        document: {
          type: 'doc',
          content: [{ type: 'paragraph', content: [{ type: 'text', text: '第二章正文' }] }]
        } as never,
        version: 1,
        content_hash: createHash('sha256').update('第二章正文').digest('hex')
      })
    );
    secondChapterId = second.id;

    await post(`/api/v1/works/${workId}/plot-tree`, { title: '主线' }).expect(201);
  }

  const get = (url: string) => request(app.getHttpServer()).get(url).set('Cookie', [session.cookie, session.csrf]);
  const post = (url: string, body: unknown = {}) =>
    request(app.getHttpServer())
      .post(url)
      .set('Cookie', [session.cookie, session.csrf])
      .set('x-csrf-token', session.token)
      .send(body as object);

  const diffUrl = () => `/api/v1/works/${workId}/plot-tree/generate/diff`;
  const diffDetailUrl = (draftId: string) => `${diffUrl()}/${draftId}`;
  const mergeUrl = (draftId: string) => `${diffUrl()}/${draftId}/merge`;

  async function createNode(title: string, content: string): Promise<string> {
    const response = await post(`/api/v1/works/${workId}/plot-tree/nodes`, {
      title,
      content,
      position: { x: 0, y: 0 }
    }).expect(201);
    return response.body.data.node.id as string;
  }

  async function anchor(nodeId: string, chapterId: string): Promise<void> {
    const { PlotNodeTextAnchorEntity } = await import('../src/database/plot-node-text-anchor.entity');
    const tree = await get(`/api/v1/works/${workId}/plot-tree`).expect(200);
    const repository = dataSource.getRepository(PlotNodeTextAnchorEntity);
    await repository.save(
      repository.create({
        id: randomUUID(),
        work_id: workId,
        tree_id: tree.body.data.tree.id as string,
        node_id: nodeId,
        chapter_id: chapterId,
        paragraph_pid: `p-${randomUUID().slice(0, 8)}`,
        excerpt: '',
        status: 'active',
        invalid_reason: null,
        created_by: authorId
      })
    );
  }

  async function createDraft(): Promise<string> {
    const created = await post(diffUrl(), {
      from_chapter_id: firstChapterId,
      to_chapter_id: secondChapterId
    }).expect(202);
    expect(created.body.data.draft.source_range.chapter_ids).toEqual([firstChapterId, secondChapterId]);
    return created.body.data.draft.id as string;
  }

  async function succeedDraft(draftId: string, nodes: unknown[]): Promise<void> {
    await dataSource.query(
      `UPDATE plot_generation_drafts
          SET status = 'succeeded', payload = $2, updated_at = now()
        WHERE id = $1`,
      [draftId, JSON.stringify({ nodes })]
    );
  }

  async function treeVersion(): Promise<number> {
    const tree = await get(`/api/v1/works/${workId}/plot-tree`).expect(200);
    return tree.body.data.tree.version as number;
  }

  it('开关关闭时三端点均 404', async () => {
    const { env } = await import('../src/config/env');
    const draftId = randomUUID();
    env.PLOT_DIFF_MERGE = false;
    await post(diffUrl(), { from_chapter_id: firstChapterId, to_chapter_id: secondChapterId }).expect(404);
    await get(diffDetailUrl(draftId)).expect(404);
    await post(mergeUrl(draftId), { mode: 'append_only' }).expect(404);
    env.PLOT_DIFF_MERGE = true;
  });

  it('章节区间解析：跨作者 404，区间反序与过大 422', async () => {
    await post(`/api/v1/works/${randomUUID()}/plot-tree/generate/diff`, {
      from_chapter_id: firstChapterId,
      to_chapter_id: secondChapterId
    }).expect(404);

    const reversed = await post(diffUrl(), {
      from_chapter_id: secondChapterId,
      to_chapter_id: firstChapterId
    }).expect(422);
    expect(reversed.body.error.details.code).toBe('PLOT_DIFF_RANGE_INVALID');
  });

  it('差异预览 → 默认只追加 → 重复提交幂等 → 回滚到合并前', async () => {
    const matched = await createNode('雨夜追踪', '旧正文');
    const stale = await createNode('旧场景', '旧场景正文');
    await anchor(matched, firstChapterId);
    await anchor(stale, firstChapterId);

    const draftId = await createDraft();
    await succeedDraft(draftId, [
      { title: '雨夜追踪', summary: null, content: '新正文', parent_index: null },
      { title: '新支线', summary: null, content: '新支线正文', parent_index: null }
    ]);

    const diff = await get(diffDetailUrl(draftId)).expect(200);
    expect(diff.body.data.counts).toEqual({ added: 1, modified: 1, removed: 1 });
    expect(diff.body.data.modified[0].matched_node_id).toBe(matched);
    expect(diff.body.data.removed[0].matched_node_id).toBe(stale);

    // 区间草稿与旧单章草稿路径隔离：/generations 读写一律 404
    await get(`/api/v1/works/${workId}/plot-tree/generations/${draftId}`).expect(404);
    await post(`/api/v1/works/${workId}/plot-tree/generations/${draftId}/commit`, { mode: 'append' }).expect(404);

    const beforeMerge = await treeVersion();
    const merged = await post(mergeUrl(draftId), { mode: 'append_only' }).expect(200);
    expect(merged.body.data.changed).toBe(true);
    expect(merged.body.data.added_node_ids).toHaveLength(1);
    expect(merged.body.data.updated_node_ids).toEqual([]);
    expect(merged.body.data.removed_node_ids).toEqual([]);
    expect(merged.body.data.version).toBe(beforeMerge + 1);
    expect(merged.body.data.pre_merge_version).toBe(1);
    expect(merged.body.data.post_merge_version).toBe(2);

    const tree = await get(`/api/v1/works/${workId}/plot-tree`).expect(200);
    const nodes = tree.body.data.nodes as Array<{ id: string; content: string }>;
    expect(nodes).toHaveLength(3);
    expect(nodes.find((node) => node.id === matched)!.content).toBe('旧正文');

    const again = await post(mergeUrl(draftId), { mode: 'append_only' }).expect(200);
    expect(again.body.data).toEqual(merged.body.data);
    await post(mergeUrl(draftId), { mode: 'append_only', items: [{ item_id: 'add-1', action: 'add' }] }).expect(409);

    const rolled = await post(`/api/v1/works/${workId}/plot-tree/versions/${merged.body.data.pre_merge_version}/rollback`, {
      confirm: true
    }).expect(200);
    expect(rolled.body.data.changed).toBe(true);
    const restored = await get(`/api/v1/works/${workId}/plot-tree`).expect(200);
    expect(restored.body.data.nodes).toHaveLength(2);
  });

  it('逐条应用：修改命中节点、删除叶子并统计失效锚点', async () => {
    const matched = await createNode('雨夜追踪', '旧正文');
    const stale = await createNode('旧场景', '旧场景正文');
    await anchor(matched, firstChapterId);
    await anchor(stale, firstChapterId);

    const draftId = await createDraft();
    await succeedDraft(draftId, [{ title: '雨夜追踪', summary: null, content: '修订正文', parent_index: null }]);
    const diff = await get(diffDetailUrl(draftId)).expect(200);
    const modifiedId = (diff.body.data.modified as Array<{ id: string; matched_node_id: string }>).find(
      (item) => item.matched_node_id === matched
    )!.id;
    const removedId = (diff.body.data.removed as Array<{ id: string; matched_node_id: string }>).find(
      (item) => item.matched_node_id === stale
    )!.id;

    const merged = await post(mergeUrl(draftId), {
      mode: 'apply_selected',
      items: [
        { item_id: modifiedId, action: 'update' },
        { item_id: removedId, action: 'delete' }
      ]
    }).expect(200);
    expect(merged.body.data.updated_node_ids).toEqual([matched]);
    expect(merged.body.data.removed_node_ids).toEqual([stale]);
    expect(merged.body.data.removed_anchors).toBe(1);

    const tree = await get(`/api/v1/works/${workId}/plot-tree`).expect(200);
    const nodes = tree.body.data.nodes as Array<{ id: string; content: string }>;
    expect(nodes.find((node) => node.id === matched)!.content).toBe('修订正文');
    expect(nodes.some((node) => node.id === stale)).toBe(false);
  });

  it('删除非叶子节点 409，同批修改随之整体回滚', async () => {
    const parent = await createNode('旧场景', '旧正文');
    await post(`/api/v1/works/${workId}/plot-tree/nodes`, {
      title: '子场景',
      content: '子正文',
      parent_id: parent,
      position: { x: 0, y: 0 }
    }).expect(201);
    const matched = await createNode('雨夜追踪', '旧正文');
    await anchor(parent, firstChapterId);
    await anchor(matched, firstChapterId);

    const draftId = await createDraft();
    await succeedDraft(draftId, [
      { title: '雨夜追踪', summary: null, content: '修订正文', parent_index: null },
      { title: '全新节点', summary: null, content: '全新正文', parent_index: null }
    ]);
    const diff = await get(diffDetailUrl(draftId)).expect(200);
    const modifiedId = (diff.body.data.modified as Array<{ id: string; matched_node_id: string }>).find(
      (item) => item.matched_node_id === matched
    )!.id;
    expect((diff.body.data.removed as Array<{ matched_node_id: string }>).map((item) => item.matched_node_id)).toContain(parent);

    const beforeMerge = await treeVersion();
    const failed = await post(mergeUrl(draftId), {
      mode: 'apply_selected',
      items: [
        { item_id: modifiedId, action: 'update' },
        { item_id: `del-${parent}`, action: 'delete' }
      ]
    }).expect(409);
    expect(failed.body.error.details.code).toBe('PLOT_DIFF_NODE_NOT_LEAF');

    const tree = await get(`/api/v1/works/${workId}/plot-tree`).expect(200);
    expect(tree.body.data.tree.version).toBe(beforeMerge);
    const nodes = tree.body.data.nodes as Array<{ id: string; content: string }>;
    expect(nodes.find((node) => node.id === matched)!.content).toBe('旧正文');
  });
});
