import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { clearAuthTables, destroyTestDatabase, testDatabaseUrl } from './test-database';

const databaseUrl = testDatabaseUrl();
process.env.NODE_ENV = 'test';
process.env.DATABASE_URL = databaseUrl;

interface Client {
  app: INestApplication;
  dataSource: DataSource;
  sessionCookie: string;
  csrfCookie: string;
  csrfToken: string;
  authorId: string;
}

describe('model binding endpoints (real PostgreSQL)', () => {
  let app: INestApplication;
  let dataSource: DataSource;
  let migrationDataSource: DataSource;
  let session: { cookie: string; csrf: string; token: string };
  let ctx: Client;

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
    ctx = await bootstrapClient();
  });

  afterAll(async () => {
    await app.close();
    await destroyTestDatabase(migrationDataSource);
  });

  async function bootstrapClient(): Promise<Client> {
    const [{ AuthorEntity }, { PasswordService }] = await Promise.all([
      import('../src/database/author.entity'),
      import('../src/auth/password.service')
    ]);
    const passwordHash = await new PasswordService().hash('correct horse');
    const author = await dataSource.getRepository(AuthorEntity).save({
      email: `binding-author-${randomUUID()}@example.com`,
      display_name: 'Binding Author',
      password_hash: passwordHash
    });

    const login = await request(app.getHttpServer())
      .post('/api/v1/auth/login')
      .send({ email: author.email, password: 'correct horse' })
      .expect(200);
    const cookies = (login.headers['set-cookie'] as unknown as string[]) ?? [];
    const sessionCookie = cookies.find((c) => c.startsWith('storyforge_session='))!.split(';')[0]!;
    const csrfCookie = cookies.find((c) => c.startsWith('storyforge_csrf='))!.split(';')[0]!;
    const csrfToken = login.body.data.csrf_token as string;
    session = { cookie: sessionCookie, csrf: csrfCookie, token: csrfToken };

    return { app, dataSource, sessionCookie, csrfCookie, csrfToken, authorId: author.id };
  }

  const put = (url: string, body: unknown) =>
    request(app.getHttpServer()).put(url)
      .set('Cookie', [session.cookie, session.csrf])
      .set('x-csrf-token', session.token)
      .send(body as object);
  const del = (url: string) =>
    request(app.getHttpServer()).delete(url)
      .set('Cookie', [session.cookie, session.csrf])
      .set('x-csrf-token', session.token);
  const get = (url: string) =>
    request(app.getHttpServer()).get(url)
      .set('Cookie', [session.cookie, session.csrf]);

  async function createModel(modelId = 'gpt-4o-mini'): Promise<string> {
    // 模型创建走 POST /ai-models（P0 既有接口）
    const created = await request(app.getHttpServer()).post('/api/v1/ai-models')
      .set('Cookie', [session.cookie, session.csrf])
      .set('x-csrf-token', session.token)
      .send({ name: `模型 ${modelId}`, model_id: modelId, provider: 'openai' })
      .expect(201);
    return created.body.data.id as string;
  }

  async function createWork(title: string): Promise<string> {
    const { WorkService } = await import('../src/writing/work.service');
    const service = new WorkService(dataSource);
    const res = await service.create(ctx.authorId, { title, description: '' });
    return res.work.id;
  }

  // ── 401 / CSRF ──

  it('rejects unauthenticated (401) and missing CSRF (403) on upsert binding', async () => {
    await request(app.getHttpServer())
      .put('/api/v1/ai-model-bindings')
      .send({ scope: 'global', model_catalog_id: randomUUID() })
      .expect(401);
    await request(app.getHttpServer())
      .put('/api/v1/ai-model-bindings')
      .set('Cookie', [session.cookie, session.csrf])
      .set('x-csrf-token', '')
      .send({ scope: 'global', model_catalog_id: randomUUID() })
      .expect(403);
  });

  // ── 422 校验 ──

  it('rejects invalid binding body with 422', async () => {
    const modelId = await createModel();
    await put('/api/v1/ai-model-bindings', { scope: 'global' }).expect(422); // 缺 model_catalog_id
    await put('/api/v1/ai-model-bindings', { scope: 'workspace', model_catalog_id: modelId }).expect(422);
    await put('/api/v1/ai-model-bindings', { scope: 'work', model_catalog_id: modelId }).expect(422); // 缺 work_id
    await put('/api/v1/ai-model-bindings', { scope: 'function', function_key: 'agent', model_catalog_id: modelId }).expect(422); // 缺 target_id
    await put('/api/v1/ai-model-bindings', {
      scope: 'function', function_key: 'plot', model_catalog_id: modelId
    }).expect(422); // 内置功能缺 work_id
  });

  // ── CRUD ──

  it('creates and lists global binding, upserts in place', async () => {
    const modelId = await createModel();
    const created = await put('/api/v1/ai-model-bindings', { scope: 'global', model_catalog_id: modelId }).expect(200);
    const binding = created.body.data as Record<string, unknown>;
    expect(binding.scope).toBe('global');
    expect(binding.model_catalog_id).toBe(modelId);

    // upsert 幂等
    const again = await put('/api/v1/ai-model-bindings', { scope: 'global', model_catalog_id: modelId }).expect(200);
    expect(again.body.data.id).toBe(binding.id);

    const list = await get('/api/v1/ai-model-bindings').expect(200);
    expect(list.body.data.total).toBe(1);
    expect(list.body.data.bindings[0].scope).toBe('global');

    // 删除
    const delRes = await del(`/api/v1/ai-model-bindings/${binding.id}`).expect(200);
    expect(delRes.body.data.deleted).toBe(true);
    const after = await get('/api/v1/ai-model-bindings').expect(200);
    expect(after.body.data.total).toBe(0);
  });

  it('rejects binding to disabled model with 409', async () => {
    const modelId = await createModel();
    await request(app.getHttpServer()).patch(`/api/v1/ai-models/${modelId}`)
      .set('Cookie', [session.cookie, session.csrf])
      .set('x-csrf-token', session.token)
      .send({ status: 'disabled' })
      .expect(200);
    await put('/api/v1/ai-model-bindings', { scope: 'global', model_catalog_id: modelId }).expect(409);
  });

  it('rejects binding to a non-existent model with 404', async () => {
    await put('/api/v1/ai-model-bindings', { scope: 'global', model_catalog_id: randomUUID() }).expect(404);
  });

  it('binds a work-level model to an owned work', async () => {
    const modelId = await createModel();
    const { WorkService } = await import('../src/writing/work.service');
    const mine = await new WorkService(dataSource).create(ctx.authorId, { title: '本人作品', description: '' });
    const res = await put('/api/v1/ai-model-bindings', {
      scope: 'work', work_id: mine.work.id, model_catalog_id: modelId
    }).expect(200);
    expect(res.body.data.work_id).toBe(mine.work.id);
  });

  // ── effective 优先级 ──

  it('resolves effective model with function > work > global priority', async () => {
    const gpt = await createModel('gpt-4o');
    const deepseek = await createModel('deepseek-chat');
    const workId = await createWork('优先作品');

    await put('/api/v1/ai-model-bindings', { scope: 'global', model_catalog_id: gpt }).expect(200);
    await put('/api/v1/ai-model-bindings', { scope: 'work', work_id: workId, model_catalog_id: deepseek }).expect(200);
    await put('/api/v1/ai-model-bindings', {
      scope: 'function', function_key: 'plot', work_id: workId, model_catalog_id: gpt
    }).expect(200);

    const plotEff = await get(`/api/v1/ai-model-bindings/effective?work_id=${workId}&function_key=plot`).expect(200);
    expect(plotEff.body.data.model_id).toBe('gpt-4o');
    expect(plotEff.body.data.source_scope).toBe('function');

    const chapterEff = await get(`/api/v1/ai-model-bindings/effective?work_id=${workId}&function_key=chapter`).expect(200);
    expect(chapterEff.body.data.model_id).toBe('deepseek-chat');
    expect(chapterEff.body.data.source_scope).toBe('work');
  });

  it('returns 503 MODEL_NOT_CONFIGURED when no model resolves', async () => {
    const res = await get('/api/v1/ai-model-bindings/effective').expect(503);
    const body = res.body as {
      error?: { code?: string; details?: { code?: string } };
    };
    expect(body.error?.details?.code).toBe('MODEL_NOT_CONFIGURED');
  });

  // ── legacy-report（P4 旧配置迁移报告）──

  it('returns the legacy report without requiring a CSRF header (read-only)', async () => {
    // 造旧值：agent.model_id + 目录条目（active）
    const modelId = await createModel('gpt-4o-mini');
    const { AgentEntity } = await import('../src/database/agent.entity');
    const agentRepo = dataSource.getRepository(AgentEntity);
    await agentRepo.save(agentRepo.create({
      id: randomUUID(),
      author_id: ctx.authorId,
      name: '报告 Agent',
      platform: 'mock',
      model_id: 'gpt-4o-mini'
    }));

    // 只读：不带 x-csrf-token 头也能成功
    const res = await request(app.getHttpServer())
      .get('/api/v1/ai-model-bindings/legacy-report')
      .set('Cookie', [session.cookie, session.csrf])
      .expect(200);
    const data = res.body.data as {
      items: Array<Record<string, unknown>>;
      matched_count: number;
      unmatched_count: number;
    };
    expect(data.matched_count).toBe(1);
    expect(data.unmatched_count).toBe(0);
    const item = data.items[0]!;
    expect(item.source).toBe('agent');
    expect(item.legacy_model_id).toBe('gpt-4o-mini');
    expect(item.match_status).toBe('matched');
    expect(item.matched_catalog_id).toBe(modelId);
    expect(item.matched_model_id).toBe('gpt-4o-mini');
    expect(item.unmatched_reason).toBeNull();
  });

  it('returns unmatched legacy items with reasons (not found / invalid)', async () => {
    // 造一个目录不存在的旧值 + 一个空串旧值
    const { AgentEntity } = await import('../src/database/agent.entity');
    const agentRepo = dataSource.getRepository(AgentEntity);
    await agentRepo.save(agentRepo.create({
      id: randomUUID(),
      author_id: ctx.authorId,
      name: '幽灵模型 Agent',
      platform: 'mock',
      model_id: 'ghost-model'
    }));
    await agentRepo.save(agentRepo.create({
      id: randomUUID(),
      author_id: ctx.authorId,
      name: '空模型 Agent',
      platform: 'mock',
      model_id: ''
    }));

    const res = await request(app.getHttpServer())
      .get('/api/v1/ai-model-bindings/legacy-report')
      .set('Cookie', [session.cookie, session.csrf])
      .expect(200);
    const data = res.body.data as {
      items: Array<Record<string, unknown>>;
      matched_count: number;
      unmatched_count: number;
    };
    expect(data.matched_count).toBe(0);
    expect(data.unmatched_count).toBe(2);
    const reasons = data.items.map((i) => i.unmatched_reason).sort();
    expect(reasons).toEqual(['legacy_value_invalid', 'model_id_not_found']);
  });
});
