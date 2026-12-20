// 接口契约 §5.7.2 库务 Job 创建（步 2）E2E（真实 PostgreSQL）
// 依据：docs/02-技术与架构/接口契约.md §5.7.2；知识库模块挂载 Agent 设计 §3.3/§六 K-Agent-0。
// 覆盖：401/422 门禁、202 创建与响应契约、GET 视图 agent_id、工具绑定/请求覆写、
//      409 TOOL_DISABLED、422 BATCH_LIMIT_EXCEEDED、404 他人条目、403 他人作品、
//      409 JOB_IN_FLIGHT、429 RATE_LIMITED。
import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { knowledgeAgentJobCreateResponseSchema } from '@storyforge/contracts';
import { clearAuthTables, destroyTestDatabase, testDatabaseUrl } from './test-database';

const databaseUrl = testDatabaseUrl();
process.env.NODE_ENV = 'test';
process.env.DATABASE_URL = databaseUrl;

describe('knowledge agent job creation (§5.7.2, real PostgreSQL)', () => {
  let app: INestApplication;
  let dataSource: DataSource;
  let migrationDataSource: DataSource;
  let session: { cookie: string; csrf: string; token: string; id: string };
  let workId: string;

  beforeAll(async () => {
    const [{ AppModule }, { configureApp }, { createDataSource }] = await Promise.all([
      import('../src/app.module'),
      import('../src/app.setup'),
      import('../src/database/data-source')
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
  });

  beforeEach(async () => {
    await clearAuthTables(dataSource);
    await bootstrap();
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

  async function bootstrap(): Promise<void> {
    const { WorkService } = await import('../src/writing/work.service');
    session = await login(`kb-agent-${randomUUID()}@example.com`, 'KB Agent Author');
    workId = (await new WorkService(dataSource).create(session.id, { title: '库务作品', description: '' })).work.id;
  }

  const post = (url: string, body: unknown = {}) =>
    request(app.getHttpServer())
      .post(url)
      .set('Cookie', [session.cookie, session.csrf])
      .set('x-csrf-token', session.token)
      .send(body as object);

  const get = (url: string) =>
    request(app.getHttpServer()).get(url).set('Cookie', [session.cookie, session.csrf]);

  /** 直接落条目（不触发 M3c-3 入库作业，避免干扰本次库务限流/互斥断言） */
  async function insertEntry(ownerId: string, scope: 'global' | 'work' = 'global', entryWorkId: string | null = null): Promise<string> {
    const id = randomUUID();
    await dataSource.query(
      `INSERT INTO knowledge_entries
         (id, owner_id, library_scope, work_id, entry_type, title, title_key, original_text, content_hash, search_text)
       VALUES ($1, $2, $3, $4, 'setting', $5, $5, $6, $7, $6)`,
      [id, ownerId, scope, scope === 'work' ? entryWorkId : null, `条目-${id.slice(0, 8)}`, '库务任务正文。', randomUUID().replace(/-/g, '').padEnd(64, '0').slice(0, 64)]
    );
    return id;
  }

  async function createAgent(name: string, authorId = session.id, status = 'active'): Promise<string> {
    const id = randomUUID();
    await dataSource.query(
      `INSERT INTO ai_agents (id, author_id, name, platform, model_id, model_config, status, is_default)
       VALUES ($1, $2, $3, 'mock', 'mock-default', '{}'::jsonb, $4, false)`,
      [id, authorId, name, status]
    );
    return id;
  }

  const url = '/api/v1/knowledge/jobs';

  it('requires login (401) and rejects invalid payloads (422)', async () => {
    await request(app.getHttpServer()).post(url).send({ kind: 'kb.type_detect', entry_id: randomUUID() }).expect(401);
    await post(url, { kind: 'kb.type_detect' }).expect(422);
    await post(url, { kind: 'kb.type_detect', entry_id: randomUUID(), unknown: 1 }).expect(422);
    await post(url, {
      kind: 'kb.type_detect',
      entry_id: randomUUID(),
      entry_ids: [randomUUID()]
    }).expect(422);
  });

  it('creates a queued job with the fallback agent and exposes it on GET (§5.7.2/§5.7.3)', async () => {
    const entryId = await insertEntry(session.id);

    const res = await post(url, { kind: 'kb.type_detect', entry_id: entryId }).expect(202);
    expect(knowledgeAgentJobCreateResponseSchema.safeParse(res.body.data).success).toBe(true);
    const { job_id, agent_id } = res.body.data as { job_id: string; agent_id: string };
    expect(res.body.data).toMatchObject({ status: 'queued', progress: { done: 0, total: 1 } });

    // 系统兜底：懒创建作者默认 Mock Agent
    const agent = await dataSource.query<{ author_id: string; is_default: boolean }[]>(
      'SELECT author_id, is_default FROM ai_agents WHERE id = $1',
      [agent_id]
    );
    expect(agent[0]).toMatchObject({ author_id: session.id, is_default: true });

    const detail = await get(`${url}/${job_id}`).expect(200);
    expect(detail.body.data).toMatchObject({
      id: job_id,
      kind: 'kb.type_detect',
      status: 'queued',
      agent_id,
      entry_id: entryId,
      progress: { stage: 'queued', processed: 0, total: 1, percent: 0 }
    });

    // 列表可按 kb.* kind 过滤（契约 kind 枚举已扩）
    const list = await get(`${url}?kind=kb.type_detect`).expect(200);
    expect(list.body.data.items.map((item: { id: string }) => item.id)).toContain(job_id);
  });

  it('uses the tool default binding and lets a request agent_id override it (§3.3 解析序)', async () => {
    const toolBound = await createAgent('工具绑定 Agent');
    await dataSource.query("UPDATE ai_tools SET agent_id = $1 WHERE tool_id = 'kb.auto_tag'", [toolBound]);

    const boundEntry = await insertEntry(session.id);
    const bound = await post(url, { kind: 'kb.auto_tag', entry_id: boundEntry }).expect(202);
    expect(bound.body.data.agent_id).toBe(toolBound);

    const overrideAgent = await createAgent('单次覆写 Agent');
    const overrideEntry = await insertEntry(session.id);
    const overridden = await post(url, {
      kind: 'kb.auto_tag',
      entry_id: overrideEntry,
      agent_id: overrideAgent
    }).expect(202);
    expect(overridden.body.data.agent_id).toBe(overrideAgent);
  });

  it('returns 409 TOOL_DISABLED when the tool is disabled', async () => {
    const entryId = await insertEntry(session.id);
    await dataSource.query("UPDATE ai_tools SET enabled = false WHERE tool_id = 'kb.structure'");

    const res = await post(url, { kind: 'kb.structure', entry_id: entryId }).expect(409);
    expect(res.body.error.details).toMatchObject({ subcode: 'TOOL_DISABLED', tool_id: 'kb.structure' });
  });

  it('rejects batches above the per-kind limit with 422 BATCH_LIMIT_EXCEEDED', async () => {
    const entryIds = await Promise.all(Array.from({ length: 21 }, () => insertEntry(session.id)));
    const res = await post(url, { kind: 'kb.structure', entry_ids: entryIds }).expect(422);
    expect(res.body.error.details).toMatchObject({
      subcode: 'BATCH_LIMIT_EXCEEDED',
      kind: 'kb.structure',
      max: 20,
      got: 21
    });
  });

  it('hides entries of other authors (404) and rejects a foreign work (403)', async () => {
    const other = await login(`kb-agent-other-${randomUUID()}@example.com`, 'Other Author');
    const { WorkService } = await import('../src/writing/work.service');
    const foreignWorkId = (await new WorkService(dataSource).create(other.id, { title: '他人作品', description: '' })).work.id;
    const foreignEntryId = await insertEntry(other.id);

    const missing = await post(url, { kind: 'kb.type_detect', entry_id: foreignEntryId }).expect(404);
    expect(missing.body.error.details.subcode).toBe('KNOWLEDGE_ENTRY_NOT_FOUND');

    const ownEntryId = await insertEntry(session.id);
    const forbidden = await post(url, {
      kind: 'kb.type_detect',
      entry_id: ownEntryId,
      work_id: foreignWorkId
    }).expect(403);
    expect(forbidden.body.error.details.code).toBe('KNOWLEDGE_AGENT_JOB_FORBIDDEN');
  });

  it('rejects a second in-flight job for the same entry and kind chain (409 JOB_IN_FLIGHT)', async () => {
    const entryId = await insertEntry(session.id);
    await post(url, { kind: 'kb.structure', entry_id: entryId }).expect(202);

    const same = await post(url, { kind: 'kb.structure', entry_id: entryId }).expect(409);
    expect(same.body.error.details.subcode).toBe('JOB_IN_FLIGHT');

    const chain = await post(url, { kind: 'kb.auto_tag', entry_id: entryId }).expect(409);
    expect(chain.body.error.details.subcode).toBe('JOB_IN_FLIGHT');
  });

  it('rate-limits the author when queued+running reaches the frozen cap (429 RATE_LIMITED)', async () => {
    await dataSource.query(
      `INSERT INTO knowledge_jobs (id, owner_id, library_scope, kind, status, input, created_by)
       SELECT gen_random_uuid(), $1, 'global', 'kb.type_detect', 'queued', '{}'::jsonb, $1
       FROM generate_series(1, 20)`,
      [session.id]
    );
    const entryId = await insertEntry(session.id);

    const res = await post(url, { kind: 'kb.type_detect', entry_id: entryId }).expect(429);
    expect(res.body.error.code).toBe('RATE_LIMITED');
    expect(res.body.error.details).toMatchObject({
      subcode: 'RATE_LIMITED',
      limit: 'author_queued_running',
      max: 20
    });
    expect(typeof res.body.error.details.retry_after_sec).toBe('number');
  });
});
