// CHARACTER_MAP 独立能力开关 E2E（角色版图 AI 建图；真实 PostgreSQL）
// 依据：灰度按作品 + 白名单作者口径（docs/07-上线与运维/灰度放量计划），运行态开关治理技术方案 §十一
// 覆盖：① 关闭态两端点 404 `CHARACTER_MAP_DISABLED`（env 默认关闭）；
//      ② PUT 作品级运行态 → 不重启 202/200 → DELETE 吊销 → 回落 404；
//      ③ 敏感口径（D3）：缺到期 422 / 禁 global 422 / 与另一敏感开关同时开启 409；
//      ④ RUNTIME_FLAGS_ENABLED=false 时按 env 判定（库内运行态行完全不参与）。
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
  cookie: string;
  csrf: string;
  token: string;
  authorId: string;
}

describe('CHARACTER_MAP switch (character-map generate / task, real PostgreSQL)', () => {
  let app: INestApplication;
  let dataSource: DataSource;
  let migrationDataSource: DataSource;
  let owner: Client;
  let workId: string;
  let originalEnabled: boolean;
  let originalOwners: string[];
  let originalCharacterMap: boolean;

  beforeAll(async () => {
    const [{ AppModule }, { configureApp }, { createDataSource }, { env }] = await Promise.all([
      import('../src/app.module'),
      import('../src/app.setup'),
      import('../src/database/data-source'),
      import('../src/config/env')
    ]);
    originalEnabled = env.RUNTIME_FLAGS_ENABLED;
    originalOwners = [...env.RUNTIME_FLAGS_OWNER_IDS];
    originalCharacterMap = env.CHARACTER_MAP;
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
    env.CHARACTER_MAP = originalCharacterMap;
    await app.close();
    await destroyTestDatabase(migrationDataSource);
  }, 300_000);

  beforeEach(async () => {
    const { env } = await import('../src/config/env');
    env.RUNTIME_FLAGS_ENABLED = true;
    env.CHARACTER_MAP = false;
    await clearAuthTables(dataSource);
    await dataSource.query('DELETE FROM runtime_flag_audits');
    await dataSource.query('DELETE FROM runtime_flags');
    owner = await bootstrapClient();
    env.RUNTIME_FLAGS_OWNER_IDS = [owner.authorId];
    const work = await post('/api/v1/works', { title: '建图开关作品', description: '' }).expect(201);
    workId = work.body.data.work.id as string;
  });

  async function bootstrapClient(): Promise<Client> {
    const [{ AuthorEntity }, { PasswordService }] = await Promise.all([
      import('../src/database/author.entity'),
      import('../src/auth/password.service')
    ]);
    const passwordHash = await new PasswordService().hash('correct horse');
    const author = await dataSource.getRepository(AuthorEntity).save({
      email: `character-map-switch-${randomUUID()}@example.com`,
      display_name: 'Character Map Switch',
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

  const get = (url: string) =>
    request(app.getHttpServer()).get(url).set('Cookie', [owner.cookie, owner.csrf]);
  const post = (url: string, body: unknown = {}) =>
    request(app.getHttpServer())
      .post(url)
      .set('Cookie', [owner.cookie, owner.csrf])
      .set('x-csrf-token', owner.token)
      .send(body as object);
  const putFlag = (body: unknown) =>
    request(app.getHttpServer())
      .put('/api/v1/runtime-flags')
      .set('Cookie', [owner.cookie, owner.csrf])
      .set('x-csrf-token', owner.token)
      .send(body as object);
  const deleteFlag = (id: string, body: unknown = { reason: '建图开关用例回滚' }) =>
    request(app.getHttpServer())
      .delete(`/api/v1/runtime-flags/${id}`)
      .set('Cookie', [owner.cookie, owner.csrf])
      .set('x-csrf-token', owner.token)
      .send(body as object);

  const generateUrl = () => `/api/v1/works/${workId}/character-map/generate`;
  const taskUrl = (taskId: string) => `/api/v1/works/${workId}/character-map/tasks/${taskId}`;

  /** 敏感开关（CHARACTER_MAP 在 D3 名单内）：作品级 + ≤24h 到期 + reason */
  async function enableMapFlag(hours = 1): Promise<string> {
    const created = await putFlag({
      flag_key: 'CHARACTER_MAP',
      scope_type: 'work',
      scope_id: workId,
      enabled: true,
      reason: '建图开关灰度试点',
      expires_at: new Date(Date.now() + hours * 60 * 60 * 1000).toISOString()
    }).expect(200);
    expect(created.body.data.row).toMatchObject({
      flag_key: 'CHARACTER_MAP',
      scope_type: 'work',
      scope_id: workId,
      enabled: true,
      status: 'active'
    });
    return created.body.data.row.id as string;
  }

  it('hides both endpoints with 404 CHARACTER_MAP_DISABLED while the switch is off', async () => {
    const generated = await post(generateUrl()).expect(404);
    expect(generated.body.error.code).toBe('NOT_FOUND');
    expect(generated.body.error.details.code).toBe('CHARACTER_MAP_DISABLED');

    const task = await get(taskUrl(randomUUID())).expect(404);
    expect(task.body.error.details.code).toBe('CHARACTER_MAP_DISABLED');
  });

  it('takes effect without restart after PUT and falls back to 404 after revoke', async () => {
    // 关闭态：即使作品有角色也不可发起
    await post(`/api/v1/works/${workId}/characters`, { name: '林砚' }).expect(201);
    await post(`/api/v1/works/${workId}/characters`, { name: '沈昭' }).expect(201);
    await post(generateUrl()).expect(404);

    const flagId = await enableMapFlag();

    // 不重启：快照写后失效，同一进程立即生效
    const generated = await post(generateUrl()).expect(202);
    const taskId = generated.body.data.aiTaskId as string;
    expect(taskId).toBeTruthy();

    const task = await get(taskUrl(taskId)).expect(200);
    expect(task.body.data.id).toBe(taskId);
    expect(task.body.data.scope).toBe('character_map');

    // 吊销 → 立即回落 404（两端点）
    const revoked = await deleteFlag(flagId).expect(200);
    expect(revoked.body.data.row).toMatchObject({ status: 'revoked' });
    await post(generateUrl()).expect(404);
    await get(taskUrl(taskId)).expect(404);
  });

  it('enforces D3 sensitive constraints: expiry required (422) and global forbidden (422)', async () => {
    const noExpiry = await putFlag({
      flag_key: 'CHARACTER_MAP',
      scope_type: 'work',
      scope_id: workId,
      enabled: true,
      reason: '缺少到期时间'
    }).expect(422);
    expect(noExpiry.body.error.details.code).toBe('RUNTIME_FLAG_EXPIRY_REQUIRED');

    const global = await putFlag({
      flag_key: 'CHARACTER_MAP',
      scope_type: 'global',
      scope_id: null,
      enabled: true,
      reason: '敏感开关禁 global',
      expires_at: new Date(Date.now() + 60 * 60 * 1000).toISOString()
    }).expect(422);
    expect(global.body.error.details.code).toBe('RUNTIME_FLAG_SENSITIVE_GLOBAL_FORBIDDEN');
  });

  it('rejects a second sensitive switch while CHARACTER_MAP is active (409)', async () => {
    await enableMapFlag();
    const conflict = await putFlag({
      flag_key: 'CHARACTER_DUET',
      scope_type: 'work',
      scope_id: workId,
      enabled: true,
      reason: '与建图开关同时开启',
      expires_at: new Date(Date.now() + 60 * 60 * 1000).toISOString()
    }).expect(409);
    expect(conflict.body.error.details.code).toBe('RUNTIME_FLAG_SENSITIVE_CONFLICT');
  });

  it('reads env only when RUNTIME_FLAGS_ENABLED=false (runtime rows ignored)', async () => {
    const { env } = await import('../src/config/env');
    const flagId = await enableMapFlag();

    // 关闭运行态：库里有 active 行也不参与判定，按 env（false）→ 404
    env.RUNTIME_FLAGS_ENABLED = false;
    await post(generateUrl()).expect(404);

    // env 打开 → 立即可用（不查库、不看运行态行）
    env.CHARACTER_MAP = true;
    await post(`/api/v1/works/${workId}/characters`, { name: '林砚' }).expect(201);
    await post(`/api/v1/works/${workId}/characters`, { name: '沈昭' }).expect(201);
    await post(generateUrl()).expect(202);

    // env 关闭 → 即使运行态行仍 active 也回落 404
    env.CHARACTER_MAP = false;
    await post(generateUrl()).expect(404);
    env.RUNTIME_FLAGS_ENABLED = true;
    expect(flagId).toBeTruthy();
  });
});
