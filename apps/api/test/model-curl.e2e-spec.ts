import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { clearAuthTables, destroyTestDatabase, testDatabaseUrl } from './test-database';

const databaseUrl = testDatabaseUrl();
process.env.NODE_ENV = 'test';
process.env.DATABASE_URL = databaseUrl;
// cURL 模板加密密钥（Base64 编码的 32 字节；缺密钥用例单独清空）
process.env.MODEL_CONFIG_ENC_KEY = Buffer.alloc(32, 3).toString('base64');
process.env.MODEL_CONFIG_ENC_KEY_VERSION = '1';

interface Client {
  app: INestApplication;
  dataSource: DataSource;
  sessionCookie: string;
  csrfCookie: string;
  csrfToken: string;
  authorId: string;
}

const VALID_CURL = [
  'curl -X POST https://api.openai.com/v1/chat/completions',
  '  -H "Authorization: Bearer sk-123"',
  '  -H "Content-Type: application/json"',
  '  -d \'{"model":"gpt-4o-mini","messages":[{"role":"user","content":"hi"}]}\''
].join(' \\\n');

describe('model curl endpoints (real PostgreSQL)', () => {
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
      email: `model-curl-${randomUUID()}@example.com`,
      display_name: 'Model Curl Author',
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

  const post = (url: string, body: unknown) =>
    request(app.getHttpServer()).post(url)
      .set('Cookie', [session.cookie, session.csrf])
      .set('x-csrf-token', session.token)
      .send(body as object);
  const put = (url: string, body: unknown) =>
    request(app.getHttpServer()).put(url)
      .set('Cookie', [session.cookie, session.csrf])
      .set('x-csrf-token', session.token)
      .send(body as object);
  const get = (url: string) =>
    request(app.getHttpServer()).get(url)
      .set('Cookie', [session.cookie, session.csrf]);

  // ── 401/403 ──

  it('rejects unauthenticated (401) and missing CSRF (403) on import', async () => {
    await request(app.getHttpServer())
      .post('/api/v1/ai-models/curl')
      .send({ curl: VALID_CURL, name: 'x', model_id: 'm' })
      .expect(401);
    await request(app.getHttpServer())
      .post('/api/v1/ai-models/curl')
      .set('Cookie', [session.cookie, session.csrf])
      .set('x-csrf-token', '')
      .send({ curl: VALID_CURL, name: 'x', model_id: 'm' })
      .expect(403);
  });

  // ── preview：不落库、不写连接 ──

  it('previews a curl without writing model or connection', async () => {
    const res = await post('/api/v1/ai-models/curl/preview', { curl: VALID_CURL }).expect(200);
    expect(res.body.data.summary.host).toBe('api.openai.com');
    expect(res.body.data.summary.auth).toBe('bearer');
    expect(res.body.data.summary.has_credential).toBe(true);
    expect(res.body.data.suggested.model_id).toBe('gpt-4o-mini');
    // 未创建模型/连接
    const models = await get('/api/v1/ai-models').expect(200);
    expect(models.body.data.total).toBe(0);
  });

  it('rejects blocked endpoint with 422', async () => {
    const res = await post('/api/v1/ai-models/curl/preview', {
      curl: 'curl -X POST http://127.0.0.1:8080/chat/completions -d \'{"model":"m","messages":[]}\''
    }).expect(422);
    expect((res.body as { error?: { details?: { code?: string } } }).error?.details?.code).toBe('CURL_ENDPOINT_BLOCKED');
  });

  // ── import：建条目 + 连接，不写绑定 ──

  it('imports a curl into model catalog with connection, no bindings', async () => {
    const res = await post('/api/v1/ai-models/curl', {
      curl: VALID_CURL,
      name: 'GPT-4o Mini',
      model_id: 'gpt-4o-mini',
      provider: 'openai'
    }).expect(201);
    const modelId = res.body.data.model_id as string;
    expect(res.body.data.connection_type).toBe('curl_openai_chat');
    expect(res.body.data.summary.host).toBe('api.openai.com');

    // 模型出现在目录
    const models = await get('/api/v1/ai-models').expect(200);
    expect(models.body.data.total).toBe(1);
    expect(models.body.data.models[0].id).toBe(modelId);
    // 没有绑定
    const bindings = await get('/api/v1/ai-model-bindings?scope=global').expect(200);
    expect(bindings.body.data.bindings.length).toBe(0);
  });

  it('rejects duplicate model_id with 409', async () => {
    await post('/api/v1/ai-models/curl', { curl: VALID_CURL, name: 'a', model_id: 'gpt-4o-mini' }).expect(201);
    const res = await post('/api/v1/ai-models/curl', {
      curl: VALID_CURL,
      name: 'b',
      model_id: 'gpt-4o-mini'
    }).expect(409);
    expect((res.body as { error?: { details?: { code?: string } } }).error?.details?.code).toBe('MODEL_DUPLICATE_ID');
  });

  it('rejects invalid curl with 422 validation error', async () => {
    const res = await post('/api/v1/ai-models/curl', {
      curl: 'curl -X GET https://api.openai.com/v1/models',
      name: 'bad',
      model_id: 'bad'
    }).expect(422);
    expect((res.body as { error?: { details?: { code?: string } } }).error?.details?.code).toBe('CURL_PROTOCOL_UNSUPPORTED');
  });

  // ── replace：替换已有 cURL 条目 ──

  it('replaces an existing curl connection template', async () => {
    const created = await post('/api/v1/ai-models/curl', {
      curl: VALID_CURL,
      name: 'GPT-4o Mini',
      model_id: 'gpt-4o-mini'
    }).expect(201);
    const modelId = created.body.data.model_id as string;

    const newCurl = [
      'curl -X POST https://api.deepseek.com/chat/completions',
      '  -H "Authorization: Bearer dsk-x"',
      '  -d \'{"model":"deepseek-chat","messages":[]}\''
    ].join(' \\\n');
    const replaced = await put(`/api/v1/ai-models/${modelId}/curl`, { curl: newCurl }).expect(200);
    expect(replaced.body.data.summary.host).toBe('api.deepseek.com');
    expect(replaced.body.data.summary.model).toBe('deepseek-chat');
  });

  it('rejects replace on non-curl model with 404', async () => {
    const created = await post('/api/v1/ai-models', {
      name: 'Plain Model',
      model_id: 'plain-1',
      provider: 'openai'
    }).expect(201);
    const modelId = created.body.data.id as string;
    await put(`/api/v1/ai-models/${modelId}/curl`, { curl: VALID_CURL }).expect(404);
  });

  it('rejects replace on non-owned model with 404', async () => {
    const savedSession = session;
    const other = await bootstrapClient();
    // bootstrapClient 会改写全局 session；显式用当前作者会话发替换请求
    session = savedSession;
    const created = await request(app.getHttpServer())
      .post('/api/v1/ai-models/curl')
      .set('Cookie', [other.sessionCookie, other.csrfCookie])
      .set('x-csrf-token', other.csrfToken)
      .send({ curl: VALID_CURL, name: 'Other', model_id: 'other-1' })
      .expect(201);
    const modelId = created.body.data.model_id as string;
    await put(`/api/v1/ai-models/${modelId}/curl`, { curl: VALID_CURL }).expect(404);
  });

  // ── 缺密钥 fail-closed：已由 ModelSecretService / ModelConnectionService 单测覆盖 ──
  // 真实 e2e 里 env 已在模块加载时解析，无法热改密钥；此处验证「模型无连接 → replace 404」边界。

  // ── 级联删除：删除模型 → 连接级联删除 ──

  it('cascades connection delete when model deleted', async () => {
    const created = await post('/api/v1/ai-models/curl', {
      curl: VALID_CURL,
      name: 'GPT-4o Mini',
      model_id: 'gpt-4o-mini'
    }).expect(201);
    const modelId = created.body.data.model_id as string;
    const connCount = await dataSource.query('SELECT count(*)::int AS c FROM ai_model_connections WHERE model_catalog_id = $1', [modelId]);
    expect(connCount[0].c).toBe(1);

    await request(app.getHttpServer())
      .delete(`/api/v1/ai-models/${modelId}`)
      .set('Cookie', [session.cookie, session.csrf])
      .set('x-csrf-token', session.token)
      .expect(200);

    const after = await dataSource.query('SELECT count(*)::int AS c FROM ai_model_connections WHERE model_catalog_id = $1', [modelId]);
    expect(after[0].c).toBe(0);
  });
});
