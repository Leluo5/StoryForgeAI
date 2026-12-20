// 接口契约 §5.7.2/§5.7.4/§5.7.5 库务 Job 执行与消费 E2E（真实 PostgreSQL + Redis）
// 覆盖：queued → Worker 执行 → result 落库 → apply 写 L0 / dismiss；
//      执行后 JOB_IN_FLIGHT 与 queued 上限（429）释放；ContextPort 注入（link_suggest）；
//      一致性检查不可 apply（422）；角色 Agent 不执行（回落兜底）。
import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { Queue } from 'bullmq';
import request from 'supertest';
import { DataSource } from 'typeorm';
import {
  knowledgeAutoTagPayloadSchema,
  knowledgeJobConsumeResponseSchema,
  knowledgeJobSchema,
  knowledgeTypeDetectPayloadSchema
} from '@storyforge/contracts';
import { KNOWLEDGE_JOBS_QUEUE_NAME } from '../src/knowledge/jobs.queue';
import { clearAuthTables, destroyTestDatabase, testDatabaseUrl } from './test-database';
import type { KnowledgeJobWorker } from '../src/knowledge/knowledge-job.worker';

const databaseUrl = testDatabaseUrl();
process.env.NODE_ENV = 'test';
process.env.DATABASE_URL = databaseUrl;

describe('knowledge agent job execution & consumption (§5.7.4/§5.7.5)', () => {
  let app: INestApplication;
  let dataSource: DataSource;
  let migrationDataSource: DataSource;
  let worker: KnowledgeJobWorker;
  let session: { cookie: string; csrf: string; token: string; id: string };

  beforeAll(async () => {
    const [{ AppModule }, { configureApp }, { createDataSource }, { KnowledgeJobWorker: WorkerClass }] =
      await Promise.all([
        import('../src/app.module'),
        import('../src/app.setup'),
        import('../src/database/data-source'),
        import('../src/knowledge/knowledge-job.worker')
      ]);
    migrationDataSource = createDataSource(databaseUrl);
    if (!migrationDataSource.isInitialized) await migrationDataSource.initialize();
    await migrationDataSource.runMigrations();
    await clearAuthTables(migrationDataSource);

    const module = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = module.createNestApplication();
    configureApp(app);
    await app.init();
    dataSource = module.get(DataSource);
    worker = module.get(WorkerClass);
  });

  beforeEach(async () => {
    await clearAuthTables(dataSource);
    session = await login(`kb-exec-${randomUUID()}@example.com`, 'KB Exec Author');
  });

  afterAll(async () => {
    await app.close();
    await destroyTestDatabase(migrationDataSource);
  });

  async function login(email: string, displayName: string): Promise<{
    cookie: string;
    csrf: string;
    token: string;
    id: string;
  }> {
    const [{ AuthorEntity }, { PasswordService }] = await Promise.all([
      import('../src/database/author.entity'),
      import('../src/auth/password.service')
    ]);
    const passwordHash = await new PasswordService().hash('correct horse');
    const author = await dataSource.getRepository(AuthorEntity).save({
      email,
      display_name: displayName,
      password_hash: passwordHash
    });
    const login = await request(app.getHttpServer())
      .post('/api/v1/auth/login')
      .send({ email, password: 'correct horse' })
      .expect(200);
    const cookies = (login.headers['set-cookie'] as unknown as string[]) ?? [];
    return {
      cookie: cookies.find((c) => c.startsWith('storyforge_session='))!.split(';')[0]!,
      csrf: cookies.find((c) => c.startsWith('storyforge_csrf='))!.split(';')[0]!,
      token: login.body.data.csrf_token as string,
      id: author.id
    };
  }

  const post = (url: string, body: unknown = {}) =>
    request(app.getHttpServer())
      .post(url)
      .set('Cookie', [session.cookie, session.csrf])
      .set('x-csrf-token', session.token)
      .send(body as object);

  const get = (url: string) =>
    request(app.getHttpServer()).get(url).set('Cookie', [session.cookie, session.csrf]);

  async function insertEntry(opts: {
    ownerId?: string;
    title?: string;
    text?: string;
    type?: string;
  } = {}): Promise<string> {
    const id = randomUUID();
    const title = opts.title ?? `条目-${id.slice(0, 8)}`;
    await dataSource.query(
      `INSERT INTO knowledge_entries
         (id, owner_id, library_scope, work_id, entry_type, title, title_key, original_text, content_hash, search_text)
       VALUES ($1, $2, 'global', NULL, $3, $4, $4, $5, $6, $5)`,
      [
        id,
        opts.ownerId ?? session.id,
        opts.type ?? 'setting',
        title,
        opts.text ?? `${title} 的正文：星海帝国以量子航道立国。`,
        randomUUID().replace(/-/g, '').padEnd(64, '0').slice(0, 64)
      ]
    );
    return id;
  }

  /** 直接驱动 Worker（e2e 不启动 BullMQ 消费者，避免跨用例竞态） */
  async function runWorker(jobId: string, attemptsMade = 0): Promise<void> {
    await worker.process({ data: { jobId }, attemptsMade } as never);
  }

  const url = '/api/v1/knowledge/jobs';

  it('structure：queued → Worker 执行 → result → apply 写 structured → GET 视图消费态', async () => {
    const entryId = await insertEntry();

    const created = await post(url, { kind: 'kb.structure', entry_id: entryId }).expect(202);
    const jobId = created.body.data.job_id as string;
    await runWorker(jobId);

    const detail = await get(`${url}/${jobId}`).expect(200);
    expect(knowledgeJobSchema.safeParse(detail.body.data).success).toBe(true);
    expect(detail.body.data).toMatchObject({
      id: jobId,
      kind: 'kb.structure',
      status: 'succeeded',
      consumed_at: null,
      consume_action: null,
      progress: { stage: 'kb.structure', processed: 1, total: 1, percent: 100 }
    });
    expect(detail.body.data.result).toMatchObject({ type: 'setting' });
    expect(detail.body.data.result.structured).toBeTruthy();

    const applied = await post(`${url}/${jobId}/apply`, {}).expect(200);
    expect(knowledgeJobConsumeResponseSchema.safeParse(applied.body.data).success).toBe(true);
    expect(applied.body.data).toMatchObject({
      job_id: jobId,
      consume_action: 'accept',
      applied: [{ entry_id: entryId, fields: ['type', 'structured'] }]
    });

    const rows = await dataSource.query<{ structured: unknown; structure_status: string; type_source: string }[]>(
      'SELECT structured, structure_status, type_source FROM knowledge_entries WHERE id = $1',
      [entryId]
    );
    expect(rows[0]!.structured).toBeTruthy();
    expect(rows[0]!.structure_status).toBe('ready');
    expect(rows[0]!.type_source).toBe('auto');

    const consumed = await get(`${url}/${jobId}`).expect(200);
    expect(consumed.body.data.consume_action).toBe('accept');
    expect(consumed.body.data.consumed_at).not.toBeNull();

    // 重复 apply：200 回放，不重复写
    const replay = await post(`${url}/${jobId}/apply`, {}).expect(200);
    expect(replay.body.data.consumed_at).toBe(applied.body.data.consumed_at);
  });

  it('执行完成释放 JOB_IN_FLIGHT 与 queued 上限（再次创建不再 409/429）', async () => {
    const entryId = await insertEntry();
    await post(url, { kind: 'kb.structure', entry_id: entryId }).expect(202);
    await post(url, { kind: 'kb.structure', entry_id: entryId }).expect(409);

    const jobs = await dataSource.query<{ id: string }[]>(
      "SELECT id FROM knowledge_jobs WHERE owner_id = $1 AND kind = 'kb.structure'",
      [session.id]
    );
    await runWorker(jobs[0]!.id);

    // 同 entry + 同 kind 已终态：JOB_IN_FLIGHT 解除
    const again = await post(url, { kind: 'kb.structure', entry_id: entryId }).expect(202);
    expect(again.body.data.status).toBe('queued');
  });

  it('执行失败可从 queued 上限中释放（429 解除）', async () => {
    // 20 条 queued 占满上限（缺 entry_ids，执行时按 KNOWLEDGE_ENTRY_NOT_FOUND 失败）
    await dataSource.query(
      `INSERT INTO knowledge_jobs (id, owner_id, library_scope, kind, status, input, created_by)
       SELECT gen_random_uuid(), $1, 'global', 'kb.type_detect', 'queued', '{}'::jsonb, $1
       FROM generate_series(1, 20)`,
      [session.id]
    );
    const entryId = await insertEntry();
    await post(url, { kind: 'kb.type_detect', entry_id: entryId }).expect(429);

    const queued = await dataSource.query<{ id: string }[]>(
      "SELECT id FROM knowledge_jobs WHERE owner_id = $1 AND status = 'queued' ORDER BY created_at LIMIT 1",
      [session.id]
    );
    await runWorker(queued[0]!.id);

    const afterFail = await dataSource.query<{ status: string }[]>(
      'SELECT status FROM knowledge_jobs WHERE id = $1',
      [queued[0]!.id]
    );
    expect(afterFail[0]!.status).toBe('failed');

    await post(url, { kind: 'kb.type_detect', entry_id: entryId }).expect(202);
  });

  it('link_suggest：ContextPort 注入后产出 links，apply 前不建边、apply 后建 manual 关联', async () => {
    const sourceId = await insertEntry({
      title: '星海航道',
      text: '星海帝国以量子航道立国，量子航道连接各大星区，是帝国命脉。'
    });
    const targetId = await insertEntry({
      title: '量子航道',
      text: '量子航道是星海帝国立国的根基，连接各大星区，属帝国命脉。'
    });

    const created = await post(url, { kind: 'kb.link_suggest', entry_id: sourceId }).expect(202);
    const jobId = created.body.data.job_id as string;
    await runWorker(jobId);

    const detail = await get(`${url}/${jobId}`).expect(200);
    expect(detail.body.data.status).toBe('succeeded');
    const result = detail.body.data.result as {
      links: Array<{ target_entry_id: string }>;
      meta: { context_entry_ids?: string[] };
    };
    expect(Array.isArray(result.meta.context_entry_ids)).toBe(true);
    expect(result.links.map((link) => link.target_entry_id)).toContain(targetId);

    const before = await dataSource.query('SELECT 1 FROM knowledge_entry_links WHERE source_entry_id = $1', [sourceId]);
    expect(before).toHaveLength(0);

    await post(`${url}/${jobId}/apply`, {}).expect(200);
    const after = await dataSource.query<{ kind: string; target_entry_id: string }[]>(
      'SELECT kind, target_entry_id FROM knowledge_entry_links WHERE source_entry_id = $1',
      [sourceId]
    );
    expect(after).toEqual([{ kind: 'manual', target_entry_id: targetId }]);
  });

  it('consistency_check：只读报告不可 apply（422），可 dismiss', async () => {
    const entryId = await insertEntry();
    const created = await post(url, { kind: 'kb.consistency_check', entry_id: entryId }).expect(202);
    const jobId = created.body.data.job_id as string;
    await runWorker(jobId);

    const detail = await get(`${url}/${jobId}`).expect(200);
    expect(detail.body.data.status).toBe('succeeded');
    expect(Array.isArray(detail.body.data.result.findings)).toBe(true);

    const rejected = await post(`${url}/${jobId}/apply`, {}).expect(422);
    expect(rejected.body.error.details.subcode).toBe('KNOWLEDGE_JOB_NOT_APPLICABLE');

    const dismissed = await post(`${url}/${jobId}/dismiss`, {}).expect(200);
    expect(dismissed.body.data).toMatchObject({ consume_action: 'dismiss', applied: [] });

    // dismiss 后 apply → 409 ALREADY_CONSUMED
    await post(`${url}/${jobId}/apply`, {}).expect(409);
  });

  it('D29：角色 Agent 不执行，执行时回落系统兜底 Agent', async () => {
    const roleAgentId = randomUUID();
    await dataSource.query(
      `INSERT INTO ai_agents (id, author_id, name, platform, model_id, model_config, status, is_default, kind, character_id)
       VALUES ($1, $2, '角色 Agent', 'mock', 'mock-default', '{}'::jsonb, 'active', false, 'role_agent', NULL)`,
      [roleAgentId, session.id]
    );
    const entryId = await insertEntry();
    const created = await post(url, { kind: 'kb.type_detect', entry_id: entryId, agent_id: roleAgentId }).expect(409);
    expect(created.body.error.details.subcode).toBe('AGENT_NOT_BINDABLE');
  });

  // 主链路补齐（§5.7.2「创建即投递」+ §5.7.2 状态机）：
  // 既有用例直接驱动 Worker，跳过了「投递」这一环；这里用真实 Redis 校验 BullMQ 消息，
  // 并用 job_events 校验 queued → running → succeeded 的落库顺序。
  it('创建即投递 knowledge-jobs（attempts=3 指数退避），执行后事件链为 queued → running → succeeded', async () => {
    const entryId = await insertEntry();
    const created = await post(url, { kind: 'kb.type_detect', entry_id: entryId }).expect(202);
    const jobId = created.body.data.job_id as string;

    const queue = new Queue(KNOWLEDGE_JOBS_QUEUE_NAME, {
      connection: { url: process.env.REDIS_URL ?? 'redis://127.0.0.1:6380' }
    });
    try {
      const message = await queue.getJob(jobId);
      expect(message).toBeTruthy();
      expect(message!.data).toMatchObject({ jobId, authorId: session.id });
      expect(message!.opts.attempts).toBe(3);
      expect(message!.opts.backoff).toMatchObject({ type: 'exponential', delay: 2_000 });

      const queuedView = await get(`${url}/${jobId}`).expect(200);
      expect(queuedView.body.data.status).toBe('queued');

      await message!.remove();
    } finally {
      await queue.close();
    }

    await runWorker(jobId);

    const events = await dataSource.query<{ type: string }[]>(
      'SELECT type FROM knowledge_job_events WHERE job_id = $1 ORDER BY event_seq',
      [jobId]
    );
    const types = events.map((event) => event.type);
    expect(types.slice(0, 2)).toEqual(['queued', 'running']);
    expect(types[types.length - 1]).toBe('succeeded');

    const detail = await get(`${url}/${jobId}`).expect(200);
    expect(detail.body.data.status).toBe('succeeded');
  });

  it('五 kind 结果结构：type_detect 批量 items、auto_tag 单条平铺且不写条目标签（§5.7.4）', async () => {
    const firstId = await insertEntry({ title: '星海帝国', text: '星海帝国以量子航道立国，控制三大星区。' });
    const secondId = await insertEntry({ title: '潮汐议会', text: '潮汐议会由七大星区代表组成，掌管航道税。' });

    // kb.type_detect 批量：result.items 聚合 + 父任务 progress 聚合
    const detectCreated = await post(url, {
      kind: 'kb.type_detect',
      entry_ids: [firstId, secondId]
    }).expect(202);
    const detectId = detectCreated.body.data.job_id as string;
    await runWorker(detectId);

    const detectDetail = await get(`${url}/${detectId}`).expect(200);
    expect(detectDetail.body.data.status).toBe('succeeded');
    expect(detectDetail.body.data.progress).toMatchObject({ processed: 2, total: 2, percent: 100 });
    const detectResult = detectDetail.body.data.result as {
      items: Array<Record<string, unknown>>;
      meta: { entry_count: number; agent_id: string };
    };
    expect(detectResult.items).toHaveLength(2);
    expect(detectResult.items.map((item) => item.entry_id)).toEqual([firstId, secondId]);
    for (const item of detectResult.items) {
      const payload = { ...item };
      delete payload.entry_id;
      expect(knowledgeTypeDetectPayloadSchema.safeParse(payload).success).toBe(true);
    }
    expect(detectResult.meta.entry_count).toBe(2);

    // kb.auto_tag 单条：字段平铺，且不写条目标签（信任自动标默认 off）
    const tagCreated = await post(url, { kind: 'kb.auto_tag', entry_id: firstId }).expect(202);
    const tagId = tagCreated.body.data.job_id as string;
    await runWorker(tagId);

    const tagDetail = await get(`${url}/${tagId}`).expect(200);
    expect(tagDetail.body.data.status).toBe('succeeded');
    const tagPayload = { ...(tagDetail.body.data.result as Record<string, unknown>) };
    delete tagPayload.meta;
    expect(knowledgeAutoTagPayloadSchema.safeParse(tagPayload).success).toBe(true);
    expect(Array.isArray(tagPayload.suggestions)).toBe(true);
    expect(Array.isArray(tagPayload.new_tag_candidates)).toBe(true);

    const tags = await dataSource.query(
      'SELECT 1 FROM knowledge_entry_tags WHERE entry_id = ANY($1::uuid[])',
      [[firstId, secondId]]
    );
    expect(tags).toHaveLength(0);
  });

  it('并发 apply 行锁：两个请求都 200，只写一次、审计一条', async () => {
    const entryId = await insertEntry();
    const created = await post(url, { kind: 'kb.structure', entry_id: entryId }).expect(202);
    const jobId = created.body.data.job_id as string;
    await runWorker(jobId);

    const [first, second] = await Promise.all([
      post(`${url}/${jobId}/apply`, {}),
      post(`${url}/${jobId}/apply`, {})
    ]);
    expect([first.status, second.status]).toEqual([200, 200]);
    expect(first.body.data.consumed_at).toBe(second.body.data.consumed_at);
    expect(first.body.data.consume_action).toBe('accept');

    const audits = await dataSource.query<{ count: string }[]>(
      "SELECT COUNT(*)::text AS count FROM audit_logs WHERE action = 'knowledge_job_apply' AND target_id = $1",
      [jobId]
    );
    expect(audits[0]!.count).toBe('1');
  });
});
