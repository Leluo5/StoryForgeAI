import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { clearAuthTables, destroyTestDatabase, testDatabaseUrl } from './test-database';

const databaseUrl = testDatabaseUrl();
process.env.NODE_ENV = 'test';
process.env.DATABASE_URL = databaseUrl;

// 运行态开关治理第三阶段 E2E（灰度放量计划 §三「批次 3 · 写路径与迁移能力」）：
// 14 个后端开关逐个验证「关闭态行为（404 / 入参被忽略）→ PUT 开启 → **不重启**生效 → DELETE 吊销 → 回落」；
// 写路径额外断言「关闭态数据库零新增行」；另证明批次 4 敏感开关未越界、
// RUNTIME_FLAGS_ENABLED=false 时运行态行完全不参与判定（回归门槛）。
// 解析上下文口径：凡带作品上下文的端点一律传 { authorId, workId }；仅作者域能力
// （功能设置面板 / 知识库合并建议）传 { authorId }，与灰度计划「按作品灰度 + 白名单作者」一致。

const BATCH3_SWITCHES = [
  'WORKBENCH_IMPORT',
  'CHAPTER_STAGE_PIPELINE',
  'CHAPTER_NAV_BATCH',
  'PLOT_NODE_DRAFT',
  'PLOT_ANCHOR_LIFECYCLE',
  'PLOT_DRAFT_TRACE',
  'PLOT_TEMPLATE_APPLY',
  'PLOT_DERIVE_FORK',
  'PLOT_DIFF_MERGE',
  'PLOT_READER_FEEDBACK',
  'KNOWLEDGE_WORK_PRIVATE',
  'KNOWLEDGE_MERGE_SUGGESTIONS',
  'FEATURE_SETTINGS_PANEL',
  'WORK_BACKUP'
] as const;

interface Client {
  cookie: string;
  csrf: string;
  token: string;
  authorId: string;
}

describe('runtime-flags batch 3 write-path switches (real PostgreSQL)', () => {
  let app: INestApplication;
  let dataSource: DataSource;
  let migrationDataSource: DataSource;
  let owner: Client;
  let workId: string;
  let chapterId: string;
  let originalEnabled: boolean;
  let originalOwners: string[];

  beforeAll(async () => {
    const [{ AppModule }, { configureApp }, { createDataSource }, { env }] = await Promise.all([
      import('../src/app.module'),
      import('../src/app.setup'),
      import('../src/database/data-source'),
      import('../src/config/env')
    ]);
    originalEnabled = env.RUNTIME_FLAGS_ENABLED;
    originalOwners = [...env.RUNTIME_FLAGS_OWNER_IDS];
    env.RUNTIME_FLAGS_ENABLED = true;
    env.RUNTIME_FLAGS_TTL_MS = 5000;

    migrationDataSource = createDataSource(databaseUrl);
    if (!migrationDataSource.isInitialized) await migrationDataSource.initialize();
    await migrationDataSource.runMigrations();
    await clearAuthTables(migrationDataSource);

    const module = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = module.createNestApplication();
    configureApp(app);
    await app.init();
    dataSource = module.get(DataSource);
  }, 300_000);

  afterAll(async () => {
    const { env } = await import('../src/config/env');
    env.RUNTIME_FLAGS_ENABLED = originalEnabled;
    env.RUNTIME_FLAGS_OWNER_IDS = originalOwners;
    for (const key of BATCH3_SWITCHES) env[key] = false;
    await app.close();
    await destroyTestDatabase(migrationDataSource);
  }, 300_000);

  beforeEach(async () => {
    const { env } = await import('../src/config/env');
    env.RUNTIME_FLAGS_ENABLED = true;
    for (const key of BATCH3_SWITCHES) env[key] = false;
    // 批次 4 敏感开关同样保持关闭，便于证明本阶段未越界
    env.PLOT_CONSISTENCY_IGNORES = false;
    env.CHARACTER_MEMORY = false;
    await clearAuthTables(dataSource);
    await dataSource.query('DELETE FROM runtime_flag_audits');
    await dataSource.query('DELETE FROM runtime_flags');
    owner = await bootstrapClient();
    env.RUNTIME_FLAGS_OWNER_IDS = [owner.authorId];

    const work = await post(owner, '/api/v1/works', { title: '批次 3 写路径作品', description: '' }).expect(201);
    workId = work.body.data.work.id as string;
    chapterId = work.body.data.first_chapter_id as string;
  });

  async function bootstrapClient(): Promise<Client> {
    const [{ AuthorEntity }, { PasswordService }] = await Promise.all([
      import('../src/database/author.entity'),
      import('../src/auth/password.service')
    ]);
    const passwordHash = await new PasswordService().hash('correct horse');
    const author = await dataSource.getRepository(AuthorEntity).save({
      email: `runtime-flags-batch3-${randomUUID()}@example.com`,
      display_name: 'Runtime Batch3',
      password_hash: passwordHash
    });
    const login = await request(app.getHttpServer())
      .post('/api/v1/auth/login')
      .send({ email: author.email, password: 'correct horse' })
      .expect(200);
    const cookies = (login.headers['set-cookie'] as unknown as string[]) ?? [];
    return {
      cookie: cookies.find((cookie) => cookie.startsWith('storyforge_session='))!.split(';')[0]!,
      csrf: cookies.find((cookie) => cookie.startsWith('storyforge_csrf='))!.split(';')[0]!,
      token: login.body.data.csrf_token as string,
      authorId: author.id
    };
  }

  const get = (client: Client, url: string) =>
    request(app.getHttpServer()).get(url).set('Cookie', [client.cookie, client.csrf]);
  const post = (client: Client, url: string, body: unknown = {}) =>
    request(app.getHttpServer())
      .post(url)
      .set('Cookie', [client.cookie, client.csrf])
      .set('x-csrf-token', client.token)
      .send(body as object);
  const patch = (client: Client, url: string, body: unknown = {}) =>
    request(app.getHttpServer())
      .patch(url)
      .set('Cookie', [client.cookie, client.csrf])
      .set('x-csrf-token', client.token)
      .send(body as object);
  const put = (client: Client, url: string, body: unknown = {}) =>
    request(app.getHttpServer())
      .put(url)
      .set('Cookie', [client.cookie, client.csrf])
      .set('x-csrf-token', client.token)
      .send(body as object);
  const putFlag = (client: Client, body: unknown) =>
    request(app.getHttpServer())
      .put('/api/v1/runtime-flags')
      .set('Cookie', [client.cookie, client.csrf])
      .set('x-csrf-token', client.token)
      .send(body as object);
  const deleteFlag = (client: Client, id: string, body: unknown = { reason: '批次 3 回滚' }) =>
    request(app.getHttpServer())
      .delete(`/api/v1/runtime-flags/${id}`)
      .set('Cookie', [client.cookie, client.csrf])
      .set('x-csrf-token', client.token)
      .send(body as object);

  /** 按作品开启一个开关，返回行 id（写后自动失效快照，不需要 reload） */
  async function enableWorkFlag(flagKey: string): Promise<string> {
    const created = await putFlag(owner, {
      flag_key: flagKey,
      scope_type: 'work',
      scope_id: workId,
      enabled: true,
      reason: `批次 3 试点开启 ${flagKey}`
    }).expect(200);
    expect(created.body.data.row).toMatchObject({
      flag_key: flagKey,
      scope_type: 'work',
      scope_id: workId,
      enabled: true,
      status: 'active'
    });
    return created.body.data.row.id as string;
  }

  async function enableAuthorFlag(flagKey: string): Promise<string> {
    const created = await putFlag(owner, {
      flag_key: flagKey,
      scope_type: 'author',
      scope_id: owner.authorId,
      enabled: true,
      reason: `批次 3 试点开启 ${flagKey}`
    }).expect(200);
    expect(created.body.data.row).toMatchObject({
      flag_key: flagKey,
      scope_type: 'author',
      scope_id: owner.authorId,
      enabled: true,
      status: 'active'
    });
    return created.body.data.row.id as string;
  }

  async function revoke(id: string): Promise<void> {
    const revoked = await deleteFlag(owner, id).expect(200);
    expect(revoked.body.data.row).toMatchObject({ status: 'revoked' });
  }

  async function scalar(sql: string, params: unknown[] = []): Promise<number> {
    const rows = (await dataSource.query(sql, params)) as Array<{ n: number | string }>;
    return Number(rows[0]?.n ?? 0);
  }

  async function createTreeAndNode(): Promise<{ treeId: string; nodeId: string }> {
    const tree = await post(owner, `/api/v1/works/${workId}/plot-tree`, { title: '主线' }).expect(201);
    const node = await post(owner, `/api/v1/works/${workId}/plot-tree/nodes`, {
      title: '初遇',
      content: '主角在旅馆初遇线人',
      position: { x: 0, y: 0 }
    }).expect(201);
    return {
      treeId: tree.body.data.tree.id as string,
      nodeId: node.body.data.node.id as string
    };
  }

  async function addSecondChapter(): Promise<string> {
    const [{ ChapterEntity }, { createHash }] = await Promise.all([
      import('../src/database/chapter.entity'),
      import('node:crypto')
    ]);
    const repository = dataSource.getRepository(ChapterEntity);
    const first = await repository.findOneByOrFail({ id: chapterId });
    const second = await repository.save(
      repository.create({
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
    return second.id;
  }

  /** 节拍表落树要用的 plot_template 知识条目（与 plot-template.e2e 同构，直接落库省接口面） */
  async function createPlotTemplateEntry(): Promise<string> {
    const { KnowledgeEntryEntity } = await import('../src/database/knowledge-entry.entity');
    const repository = dataSource.getRepository(KnowledgeEntryEntity);
    const id = randomUUID();
    const title = `英雄之旅-${id.slice(0, 8)}`;
    const entry = repository.create({
      id,
      owner_id: owner.authorId,
      library_scope: 'global',
      work_id: null,
      entry_type: 'plot_template',
      type_source: 'manual',
      title,
      title_key: title.toLowerCase(),
      original_text: '',
      content_hash: id.replace(/-/g, '').padEnd(64, '0'),
      search_text: '',
      structured: {
        structure_name: '英雄之旅',
        description: '经典结构',
        beats: [
          { order: 1, name: '启程', description: '主角离开故乡', purpose: '建立动机' },
          { order: 2, name: '试炼', description: '主角接受考验', purpose: '抬高风险' }
        ]
      },
      structure_status: 'ready'
    });
    return (await repository.save(entry)).id;
  }

  /** 读者反馈关联只接受 reader_feedback 类型条目（RF-02），直接落库省接口面 */
  async function createReaderFeedbackEntry(): Promise<string> {
    const { KnowledgeEntryEntity } = await import('../src/database/knowledge-entry.entity');
    const repository = dataSource.getRepository(KnowledgeEntryEntity);
    const id = randomUUID();
    const title = `反馈-${id}`;
    const entry = repository.create({
      id,
      owner_id: owner.authorId,
      library_scope: 'global',
      work_id: null,
      entry_type: 'reader_feedback',
      type_source: 'manual',
      title,
      title_key: title,
      original_text: '第 3 章追读下滑 12%',
      content_hash: id.replace(/-/g, '').padEnd(64, '0'),
      structure_status: 'ready'
    });
    return (await repository.save(entry)).id;
  }

  const importBody = (title: string) => ({
    dry_run: false,
    volumes: [{ title: '导入卷', chapters: [{ title, markdown: '# 标题\n\n正文。' }] }]
  });

  // ── 关闭态统一门禁：14 个开关全部 404 且错误码沿用各模块既有常量 ──

  const closedGateCases: Array<{ flagKey: string; code: string; call: () => request.Test }> = [
    {
      flagKey: 'WORKBENCH_IMPORT',
      code: 'WORKBENCH_IMPORT_DISABLED',
      call: () => post(owner, `/api/v1/works/${workId}/import/markdown`, importBody('门禁导入章'))
    },
    {
      flagKey: 'CHAPTER_STAGE_PIPELINE',
      code: 'CHAPTER_STAGE_PIPELINE_DISABLED',
      call: () => patch(owner, `/api/v1/works/${workId}/chapters/${chapterId}/stage`, { stage: 'revising' })
    },
    {
      flagKey: 'CHAPTER_NAV_BATCH',
      code: 'CHAPTER_NAV_BATCH_DISABLED',
      call: () => patch(owner, `/api/v1/works/${workId}/chapters/batch`, { action: 'rename_sequential', ids: [chapterId] })
    },
    {
      flagKey: 'PLOT_NODE_DRAFT',
      code: 'PLOT_NODE_DRAFT_DISABLED',
      call: () => post(owner, `/api/v1/works/${workId}/plot-tree/nodes/${randomUUID()}/draft`, { chapter_id: chapterId })
    },
    {
      flagKey: 'PLOT_ANCHOR_LIFECYCLE',
      code: 'PLOT_ANCHOR_LIFECYCLE_DISABLED',
      call: () => get(owner, `/api/v1/works/${workId}/plot-anchors`)
    },
    {
      flagKey: 'PLOT_DRAFT_TRACE',
      code: 'PLOT_DRAFT_TRACE_DISABLED',
      call: () => get(owner, `/api/v1/works/${workId}/chapters/${chapterId}/draft-origins`)
    },
    {
      flagKey: 'PLOT_TEMPLATE_APPLY',
      code: 'PLOT_TEMPLATE_DISABLED',
      call: () => get(owner, `/api/v1/works/${workId}/plot-tree/template-drafts/${randomUUID()}`)
    },
    {
      flagKey: 'PLOT_DERIVE_FORK',
      code: 'PLOT_DERIVE_FORK_DISABLED',
      call: () => get(owner, `/api/v1/works/${workId}/plot-tree/derivations/${randomUUID()}/forks/compare`)
    },
    {
      flagKey: 'PLOT_DIFF_MERGE',
      code: 'PLOT_DIFF_DISABLED',
      call: () =>
        post(owner, `/api/v1/works/${workId}/plot-tree/generate/diff`, {
          from_chapter_id: chapterId,
          to_chapter_id: chapterId
        })
    },
    {
      flagKey: 'PLOT_READER_FEEDBACK',
      code: 'PLOT_READER_FEEDBACK_DISABLED',
      call: () => get(owner, `/api/v1/works/${workId}/reader-signals`)
    },
    {
      flagKey: 'KNOWLEDGE_MERGE_SUGGESTIONS',
      code: 'KNOWLEDGE_MERGE_DISABLED',
      call: () => get(owner, '/api/v1/knowledge/merge-suggestions')
    },
    {
      flagKey: 'FEATURE_SETTINGS_PANEL',
      code: 'FEATURE_SETTINGS_PANEL_DISABLED',
      call: () => get(owner, '/api/v1/feature-settings')
    },
    {
      flagKey: 'WORK_BACKUP',
      code: 'WORK_BACKUP_DISABLED',
      call: () => get(owner, `/api/v1/works/${workId}/backups`)
    }
  ];

  it('关闭态：12 个门禁开关全部 404 且沿用既有错误码', async () => {
    for (const testCase of closedGateCases) {
      const response = await testCase.call().expect(404);
      expect(response.body.error.details.code).toBe(testCase.code);
    }
    // KNOWLEDGE_WORK_PRIVATE 无 404 门禁语义：关闭态是「入参被忽略」，单独在下面用例验证
    expect(BATCH3_SWITCHES).toHaveLength(14);
  });

  // ── 逐开关「关闭 → PUT → 不重启生效 → DELETE → 回落」 ──

  it('WORKBENCH_IMPORT：关闭态 404 且零写入 → PUT → 导入落库 → DELETE → 回落', async () => {
    const before = await scalar('SELECT count(*)::int AS n FROM chapters WHERE work_id = $1', [workId]);
    const closed = await post(owner, `/api/v1/works/${workId}/import/markdown`, importBody('导入章')).expect(404);
    expect(closed.body.error.details.code).toBe('WORKBENCH_IMPORT_DISABLED');
    expect(await scalar('SELECT count(*)::int AS n FROM chapters WHERE work_id = $1', [workId])).toBe(before);

    const id = await enableWorkFlag('WORKBENCH_IMPORT');
    // 不重启、不 reload：下一个请求直接进入导入事务
    const imported = await post(owner, `/api/v1/works/${workId}/import/markdown`, importBody('导入章')).expect(200);
    expect(imported.body.data.created_chapters).toHaveLength(1);
    expect(await scalar('SELECT count(*)::int AS n FROM chapters WHERE work_id = $1', [workId])).toBe(before + 1);

    await revoke(id);
    const closedAgain = await post(owner, `/api/v1/works/${workId}/import/markdown`, importBody('回落章')).expect(404);
    expect(closedAgain.body.error.details.code).toBe('WORKBENCH_IMPORT_DISABLED');
  });

  it('CHAPTER_STAGE_PIPELINE：关闭态 404 且阶段不变 → PUT → 流转成功 → DELETE → 回落', async () => {
    const stageOf = async () => {
      const rows = (await dataSource.query('SELECT stage FROM chapters WHERE id = $1', [chapterId])) as Array<{ stage: string }>;
      return rows[0]!.stage;
    };
    await patch(owner, `/api/v1/works/${workId}/chapters/${chapterId}/stage`, { stage: 'revising' }).expect(404);
    expect(await stageOf()).toBe('draft');

    const id = await enableWorkFlag('CHAPTER_STAGE_PIPELINE');
    const revised = await patch(owner, `/api/v1/works/${workId}/chapters/${chapterId}/stage`, { stage: 'revising' }).expect(200);
    expect(revised.body.data).toMatchObject({ stage: 'revising', previous_stage: 'draft' });
    expect(await stageOf()).toBe('revising');

    await revoke(id);
    const closedAgain = await patch(owner, `/api/v1/works/${workId}/chapters/${chapterId}/stage`, { stage: 'draft' }).expect(404);
    expect(closedAgain.body.error.details.code).toBe('CHAPTER_STAGE_PIPELINE_DISABLED');
    expect(await stageOf()).toBe('revising');
  });

  it('CHAPTER_NAV_BATCH：关闭态 404 不改标题 → PUT → 批量改名 → DELETE → 回落', async () => {
    const titleOf = async () => {
      const rows = (await dataSource.query('SELECT title FROM chapters WHERE id = $1', [chapterId])) as Array<{ title: string }>;
      return rows[0]!.title;
    };
    await patch(owner, `/api/v1/works/${workId}/chapters/batch`, {
      action: 'rename_sequential',
      ids: [chapterId],
      payload: { start: 7 }
    }).expect(404);
    expect(await titleOf()).toBe('第一章');

    const id = await enableWorkFlag('CHAPTER_NAV_BATCH');
    await patch(owner, `/api/v1/works/${workId}/chapters/batch`, {
      action: 'rename_sequential',
      ids: [chapterId],
      payload: { start: 7 }
    }).expect(200);
    expect(await titleOf()).toBe('第 7 章');

    await revoke(id);
    await patch(owner, `/api/v1/works/${workId}/chapters/batch`, {
      action: 'rename_sequential',
      ids: [chapterId],
      payload: { start: 9 }
    }).expect(404);
    expect(await titleOf()).toBe('第 7 章');
  });

  it('PLOT_NODE_DRAFT：关闭态 404 且不建任务 → PUT → 起草 201 → DELETE → 回落', async () => {
    const { nodeId } = await createTreeAndNode();
    const taskCount = () => scalar('SELECT count(*)::int AS n FROM ai_tasks WHERE work_id = $1', [workId]);

    await post(owner, `/api/v1/works/${workId}/plot-tree/nodes/${nodeId}/draft`, { chapter_id: chapterId }).expect(404);
    expect(await taskCount()).toBe(0);

    const id = await enableWorkFlag('PLOT_NODE_DRAFT');
    const created = await post(owner, `/api/v1/works/${workId}/plot-tree/nodes/${nodeId}/draft`, {
      chapter_id: chapterId
    }).expect(201);
    expect(created.body.data.draft.node_id).toBe(nodeId);
    expect(await taskCount()).toBeGreaterThan(0);

    await revoke(id);
    await post(owner, `/api/v1/works/${workId}/plot-tree/nodes/${nodeId}/draft`, { chapter_id: chapterId }).expect(404);
  });

  it('PLOT_ANCHOR_LIFECYCLE：关闭态 404 且零事件 → PUT → 列表 200 → DELETE → 回落', async () => {
    const eventCount = () => scalar('SELECT count(*)::int AS n FROM plot_anchor_events WHERE work_id = $1', [workId]);
    await post(owner, `/api/v1/works/${workId}/plot-anchors/${randomUUID()}/rebind`, {
      paragraph_pid: 'p-1'
    }).expect(404);
    expect(await eventCount()).toBe(0);

    const id = await enableWorkFlag('PLOT_ANCHOR_LIFECYCLE');
    const listed = await get(owner, `/api/v1/works/${workId}/plot-anchors`).expect(200);
    expect(listed.body.data.anchors).toEqual([]);

    await revoke(id);
    await get(owner, `/api/v1/works/${workId}/plot-anchors`).expect(404);
  });

  it('PLOT_DRAFT_TRACE：关闭态 404 且导入不写来源 → PUT → 来源落库 → DELETE → 回落', async () => {
    // 导入本身由 WORKBENCH_IMPORT 控制，先打开它，才能验证「来源写入」这一副作用
    const importFlag = await enableWorkFlag('WORKBENCH_IMPORT');
    const originCount = () => scalar('SELECT count(*)::int AS n FROM chapter_draft_origins WHERE work_id = $1', [workId]);

    await get(owner, `/api/v1/works/${workId}/chapters/${chapterId}/draft-origins`).expect(404);
    await post(owner, `/api/v1/works/${workId}/import/markdown`, importBody('来源关闭章')).expect(200);
    expect(await originCount()).toBe(0);

    const id = await enableWorkFlag('PLOT_DRAFT_TRACE');
    const listed = await get(owner, `/api/v1/works/${workId}/chapters/${chapterId}/draft-origins`).expect(200);
    expect(listed.body.data.origins).toEqual([]);
    await post(owner, `/api/v1/works/${workId}/import/markdown`, importBody('来源开启章')).expect(200);
    expect(await originCount()).toBeGreaterThan(0);

    await revoke(id);
    await revoke(importFlag);
    await get(owner, `/api/v1/works/${workId}/chapters/${chapterId}/draft-origins`).expect(404);
  });

  it('PLOT_TEMPLATE_APPLY：关闭态 404 且零草稿 → PUT → 预览 201 → DELETE → 回落', async () => {
    // target.mode='tree' 只在作品尚无剧情树时可用（已有树会 409 PLOT_TREE_EXISTS），故先不建树
    const entryId = await createPlotTemplateEntry();
    const draftCount = () => scalar('SELECT count(*)::int AS n FROM plot_generation_drafts WHERE work_id = $1', [workId]);
    const body = { entry_id: entryId, target: { mode: 'tree' } };

    await post(owner, `/api/v1/works/${workId}/plot-tree/template-drafts`, body).expect(404);
    expect(await draftCount()).toBe(0);

    const id = await enableWorkFlag('PLOT_TEMPLATE_APPLY');
    const preview = await post(owner, `/api/v1/works/${workId}/plot-tree/template-drafts`, body).expect(201);
    expect(preview.body.data.draft.work_id).toBe(workId);
    expect(await draftCount()).toBe(1);

    await revoke(id);
    await post(owner, `/api/v1/works/${workId}/plot-tree/template-drafts`, body).expect(404);
  });

  it('PLOT_DERIVE_FORK：关闭态 404 且零分叉 → PUT → 进入业务校验 → DELETE → 回落', async () => {
    const { treeId, nodeId } = await createTreeAndNode();
    const forkCount = () => scalar('SELECT count(*)::int AS n FROM plot_derive_forks WHERE created_by = $1', [owner.authorId]);
    const stepId = randomUUID();

    const closed = await post(
      owner,
      `/api/v1/works/${workId}/plot-tree/derivations/${randomUUID()}/forks`,
      { parent_step_id: stepId }
    ).expect(404);
    expect(closed.body.error.details.code).toBe('PLOT_DERIVE_FORK_DISABLED');
    expect(await forkCount()).toBe(0);

    const id = await enableWorkFlag('PLOT_DERIVE_FORK');
    // 不重启：同一请求已越过开关门禁，落到会话/步骤校验（不再是开关码）
    const opened = await post(
      owner,
      `/api/v1/works/${workId}/plot-tree/derivations/${randomUUID()}/forks`,
      { parent_step_id: stepId }
    );
    expect(opened.status).toBeGreaterThanOrEqual(400);
    expect(opened.body.error?.details?.code).not.toBe('PLOT_DERIVE_FORK_DISABLED');
    expect(await forkCount()).toBe(0);

    await revoke(id);
    const closedAgain = await post(
      owner,
      `/api/v1/works/${workId}/plot-tree/derivations/${randomUUID()}/forks`,
      { parent_step_id: stepId }
    ).expect(404);
    expect(closedAgain.body.error.details.code).toBe('PLOT_DERIVE_FORK_DISABLED');
    expect(treeId).toBeTruthy();
    expect(nodeId).toBeTruthy();
  });

  it('PLOT_DIFF_MERGE：关闭态 404 且零草稿 → PUT → 202 建差异草稿 → DELETE → 回落', async () => {
    await post(owner, `/api/v1/works/${workId}/plot-tree`, { title: '主线' }).expect(201);
    const secondChapterId = await addSecondChapter();
    const draftCount = () => scalar('SELECT count(*)::int AS n FROM plot_generation_drafts WHERE work_id = $1', [workId]);
    const body = { from_chapter_id: chapterId, to_chapter_id: secondChapterId };

    await post(owner, `/api/v1/works/${workId}/plot-tree/generate/diff`, body).expect(404);
    expect(await draftCount()).toBe(0);

    const id = await enableWorkFlag('PLOT_DIFF_MERGE');
    const created = await post(owner, `/api/v1/works/${workId}/plot-tree/generate/diff`, body).expect(202);
    expect(created.body.data.draft.source_range.chapter_ids).toEqual([chapterId, secondChapterId]);
    expect(await draftCount()).toBe(1);

    await revoke(id);
    await post(owner, `/api/v1/works/${workId}/plot-tree/generate/diff`, body).expect(404);
  });

  it('PLOT_READER_FEEDBACK：关闭态 404 且零链接 → PUT → 新建关联 201 → DELETE → 回落', async () => {
    const entryId = await createReaderFeedbackEntry();
    const linkCount = () => scalar('SELECT count(*)::int AS n FROM reader_feedback_links WHERE work_id = $1', [workId]);
    const body = { entry_id: entryId, start_chapter_id: chapterId, signal_kind: 'note', note: '节奏偏慢' };

    await get(owner, `/api/v1/works/${workId}/reader-signals`).expect(404);
    await post(owner, `/api/v1/works/${workId}/reader-signals`, body).expect(404);
    expect(await linkCount()).toBe(0);

    const id = await enableWorkFlag('PLOT_READER_FEEDBACK');
    const listed = await get(owner, `/api/v1/works/${workId}/reader-signals`).expect(200);
    expect(listed.body.data.links).toEqual([]);
    const created = await post(owner, `/api/v1/works/${workId}/reader-signals`, body).expect(201);
    expect(created.body.data.link.entry_id).toBe(entryId);
    expect(await linkCount()).toBe(1);

    await revoke(id);
    await get(owner, `/api/v1/works/${workId}/reader-signals`).expect(404);
  });

  it('KNOWLEDGE_WORK_PRIVATE：关闭态入参被忽略且可见性 404 → PUT → 私有条目/切换生效 → DELETE → 回落', async () => {
    const visibilityOf = async (entryId: string) => {
      const rows = (await dataSource.query(
        'SELECT visibility, library_scope FROM knowledge_entries WHERE id = $1',
        [entryId]
      )) as Array<{ visibility: string; library_scope: string }>;
      return rows[0]!;
    };

    const closedCreate = await post(owner, '/api/v1/knowledge/entries', {
      scope: 'global',
      visibility: 'work',
      home_work_id: workId,
      title: '关闭态条目',
      text: '关闭态按旧口径落库。'
    }).expect(201);
    const closedEntryId = closedCreate.body.data.id as string;
    expect(closedCreate.body.data).toMatchObject({ visibility: 'global', home_work_id: null });
    expect((await visibilityOf(closedEntryId)).library_scope).toBe('global');

    const closedSwitch = await put(owner, `/api/v1/knowledge/entries/${closedEntryId}/visibility`, {
      visibility: 'work',
      home_work_id: workId,
      confirm: true
    }).expect(404);
    expect(closedSwitch.body.error.details.code).toBe('KNOWLEDGE_WORK_PRIVATE_DISABLED');

    const id = await enableWorkFlag('KNOWLEDGE_WORK_PRIVATE');
    const openedCreate = await post(owner, '/api/v1/knowledge/entries', {
      scope: 'work',
      work_id: workId,
      visibility: 'work',
      title: '作品私有条目',
      text: '开启后落作品私有。'
    }).expect(201);
    expect(openedCreate.body.data).toMatchObject({ visibility: 'work', home_work_id: workId });
    const switched = await put(owner, `/api/v1/knowledge/entries/${closedEntryId}/visibility`, {
      visibility: 'work',
      home_work_id: workId,
      confirm: true
    }).expect(200);
    expect(switched.body.data).toMatchObject({ visibility: 'work', home_work_id: workId });

    await revoke(id);
    const closedAgain = await put(owner, `/api/v1/knowledge/entries/${closedEntryId}/visibility`, {
      visibility: 'global',
      confirm: true
    }).expect(404);
    expect(closedAgain.body.error.details.code).toBe('KNOWLEDGE_WORK_PRIVATE_DISABLED');
    // 关闭态不产生写入：可见性保持开启时写入的作品私有
    expect((await visibilityOf(closedEntryId)).visibility).toBe('work');
  });

  it('KNOWLEDGE_MERGE_SUGGESTIONS：关闭态 404 且零建议 → PUT → 列表 200 → DELETE → 回落', async () => {
    const suggestionCount = () => scalar('SELECT count(*)::int AS n FROM knowledge_merge_suggestions');
    await get(owner, '/api/v1/knowledge/merge-suggestions').expect(404);
    await post(owner, '/api/v1/knowledge/merge-suggestions/scan', { dry_run: true }).expect(404);
    expect(await suggestionCount()).toBe(0);

    const id = await enableAuthorFlag('KNOWLEDGE_MERGE_SUGGESTIONS');
    const listed = await get(owner, '/api/v1/knowledge/merge-suggestions').expect(200);
    expect(Array.isArray(listed.body.data.items)).toBe(true);

    await revoke(id);
    await get(owner, '/api/v1/knowledge/merge-suggestions').expect(404);
  });

  it('FEATURE_SETTINGS_PANEL：关闭态 404 → PUT（作者域）→ 快照 200 → DELETE → 回落', async () => {
    await get(owner, '/api/v1/feature-settings').expect(404);

    const id = await enableAuthorFlag('FEATURE_SETTINGS_PANEL');
    const snapshot = await get(owner, '/api/v1/feature-settings').expect(200);
    expect(Array.isArray(snapshot.body.data.categories)).toBe(true);

    await revoke(id);
    await get(owner, '/api/v1/feature-settings').expect(404);
  });

  it('WORK_BACKUP：关闭态 404 且零备份行 → PUT → 历史 200 → DELETE → 回落', async () => {
    const backupCount = () => scalar('SELECT count(*)::int AS n FROM work_backups WHERE work_id = $1', [workId]);
    await get(owner, `/api/v1/works/${workId}/backups`).expect(404);
    await post(owner, `/api/v1/works/${workId}/backups`).expect(404);
    expect(await backupCount()).toBe(0);

    const id = await enableWorkFlag('WORK_BACKUP');
    const listed = await get(owner, `/api/v1/works/${workId}/backups`).expect(200);
    expect(listed.body.data.backups).toEqual([]);

    await revoke(id);
    await get(owner, `/api/v1/works/${workId}/backups`).expect(404);
  });

  // ── 边界与回归 ──

  it('范围边界：批次 4 敏感开关写入运行态行也不生效（仍按 env 判定）', async () => {
    // 先按批次 2 的方式打开外层一致性只读开关，才能走到 ignores 子开关的门禁
    await putFlag(owner, {
      flag_key: 'PLOT_CONSISTENCY',
      scope_type: 'work',
      scope_id: workId,
      enabled: true,
      reason: '范围边界：只开批次 2 只读开关'
    }).expect(200);

    await putFlag(owner, {
      flag_key: 'PLOT_CONSISTENCY_IGNORES',
      scope_type: 'work',
      scope_id: workId,
      enabled: true,
      reason: '范围边界：批次 4 未接线',
      // 敏感开关写入必须带 ≤24h 到期，本用例只借它证明运行态行不生效
      expires_at: new Date(Date.now() + 60 * 60 * 1000).toISOString()
    }).expect(200);

    const ignores = await get(owner, `/api/v1/works/${workId}/consistency/ignores`).expect(404);
    expect(ignores.body.error.details.code).toBe('PLOT_CONSISTENCY_IGNORES_DISABLED');
  });

  it('RUNTIME_FLAGS_ENABLED=false：运行态行不参与判定，env 仍是唯一来源', async () => {
    const { env } = await import('../src/config/env');
    await enableWorkFlag('PLOT_READER_FEEDBACK');

    env.RUNTIME_FLAGS_ENABLED = false;
    try {
      // 表里有开启行，但开关关闭时行为与改造前一致：仍然 404
      await get(owner, `/api/v1/works/${workId}/reader-signals`).expect(404);
      env.PLOT_READER_FEEDBACK = true;
      const byEnv = await get(owner, `/api/v1/works/${workId}/reader-signals`).expect(200);
      expect(byEnv.body.data.links).toEqual([]);
      env.PLOT_READER_FEEDBACK = false;
    } finally {
      env.RUNTIME_FLAGS_ENABLED = true;
    }

    // 恢复运行态读取后，同一行重新生效（证明 false 分支确实短路、未污染快照）
    await get(owner, `/api/v1/works/${workId}/reader-signals`).expect(200);
  });
});
