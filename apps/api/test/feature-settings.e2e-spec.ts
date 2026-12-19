import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { clearAuthTables, destroyTestDatabase, testDatabaseUrl } from './test-database';

const databaseUrl = testDatabaseUrl();
process.env.NODE_ENV = 'test';
process.env.DATABASE_URL = databaseUrl;

// W28 T04 功能设置接口集成测试（真实 PostgreSQL）：
// 开关关闭 404、未登录 401 / 缺 CSRF 403、GET 65 项快照、PUT 基础键生效、
// 未知/锁定/高级未确认/范围错误码、已接线高级项写入、DELETE 幂等、跨作者隔离、站点设置响应不暴露覆盖列。

interface Client {
  cookie: string;
  csrf: string;
  token: string;
  authorId: string;
}

describe('feature-settings endpoints (W28 T03/T04, real PostgreSQL)', () => {
  let app: INestApplication;
  let dataSource: DataSource;
  let migrationDataSource: DataSource;
  let clientA: Client;
  let clientB: Client;
  let originalFlag: boolean;

  beforeAll(async () => {
    const [{ AppModule }, { configureApp }, { createDataSource }, { env }] = await Promise.all([
      import('../src/app.module'),
      import('../src/app.setup'),
      import('../src/database/data-source'),
      import('../src/config/env')
    ]);
    originalFlag = env.FEATURE_SETTINGS_PANEL;
    env.FEATURE_SETTINGS_PANEL = true;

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
    env.FEATURE_SETTINGS_PANEL = originalFlag;
    await app.close();
    await destroyTestDatabase(migrationDataSource);
  }, 300_000);

  beforeEach(async () => {
    await clearAuthTables(dataSource);
    clientA = await bootstrapClient('a');
    clientB = await bootstrapClient('b');
  });

  async function bootstrapClient(label: string): Promise<Client> {
    const [{ AuthorEntity }, { PasswordService }] = await Promise.all([
      import('../src/database/author.entity'),
      import('../src/auth/password.service')
    ]);
    const passwordHash = await new PasswordService().hash('correct horse');
    const author = await dataSource.getRepository(AuthorEntity).save({
      email: `feature-${label}-${randomUUID()}@example.com`,
      display_name: `Feature ${label}`,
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

  const getSettings = (client: Client) =>
    request(app.getHttpServer())
      .get('/api/v1/feature-settings')
      .set('Cookie', [client.cookie, client.csrf]);
  const putSettings = (client: Client, body: unknown) =>
    request(app.getHttpServer())
      .put('/api/v1/feature-settings')
      .set('Cookie', [client.cookie, client.csrf])
      .set('x-csrf-token', client.token)
      .send(body as object);
  const deleteSetting = (client: Client, key: string) =>
    request(app.getHttpServer())
      .delete(`/api/v1/feature-settings/${key}`)
      .set('Cookie', [client.cookie, client.csrf])
      .set('x-csrf-token', client.token);

  it('未登录 401，缺 CSRF 403', async () => {
    await request(app.getHttpServer()).get('/api/v1/feature-settings').expect(401);
    await request(app.getHttpServer())
      .put('/api/v1/feature-settings')
      .set('Cookie', [clientA.cookie, clientA.csrf])
      .set('x-csrf-token', '')
      .send({ values: { 'writing.autosave_delay_ms': 500 } })
      .expect(403);
  });

  it('GET 返回 6 分类 65 项定义与默认生效值', async () => {
    const res = await getSettings(clientA).expect(200);
    const snapshot = res.body.data;
    expect(snapshot.categories).toHaveLength(6);
    expect(snapshot.categories.flatMap((category: { items: unknown[] }) => category.items)).toHaveLength(65);
    expect(Object.keys(snapshot.values)).toHaveLength(65);
    expect(snapshot.overrides).toEqual({});
    expect(snapshot.values['writing.autosave_delay_ms']).toBe(300);

    const autosave = snapshot.categories
      .flatMap((category: { items: { key: string }[] }) => category.items)
      .find((item: { key: string }) => item.key === 'writing.autosave_delay_ms');
    expect(autosave).toMatchObject({
      level: 'basic',
      runtime_state: 'active',
      type: 'number',
      default: 300,
      value: 300,
      overridden: false
    });
    const locked = snapshot.categories
      .flatMap((category: { items: { key: string }[] }) => category.items)
      .find((item: { key: string }) => item.key === 'character.alias_max');
    expect(locked).toMatchObject({ level: 'locked', lock_reason: 'contract', value: 10 });
  });

  it('PUT 基础键后生效并写入覆盖；DELETE 回默认且幂等', async () => {
    const put = await putSettings(clientA, {
      values: { 'writing.autosave_delay_ms': 800, 'interface.reduce_motion': true }
    }).expect(200);
    expect(put.body.data.values['writing.autosave_delay_ms']).toBe(800);
    expect(put.body.data.overrides).toEqual({
      'writing.autosave_delay_ms': 800,
      'interface.reduce_motion': true
    });

    const removed = await deleteSetting(clientA, 'writing.autosave_delay_ms').expect(200);
    expect(removed.body.data.values['writing.autosave_delay_ms']).toBe(300);
    expect(removed.body.data.overrides).toEqual({ 'interface.reduce_motion': true });

    const again = await deleteSetting(clientA, 'writing.autosave_delay_ms').expect(200);
    expect(again.body.data.overrides).toEqual({ 'interface.reduce_motion': true });
  });

  it('错误码：未知 422、锁定 409、高级未确认 409、范围 422；已接线高级项可写入', async () => {
    const unknown = await putSettings(clientA, { values: { 'writing.not_exist': 1 } }).expect(422);
    expect(unknown.body.error.details.code).toBe('FEATURE_SETTING_UNKNOWN');

    const locked = await putSettings(clientA, { values: { 'character.alias_max': 3 } }).expect(409);
    expect(locked.body.error.details.code).toBe('FEATURE_SETTING_READONLY');

    const advanced = await putSettings(clientA, { values: { 'knowledge.chunk_size': 4000 } }).expect(409);
    expect(advanced.body.error.details.code).toBe('FEATURE_SETTING_ADVANCED_REQUIRED');

    // W28 知识库作者上下文批次接线后：分块大小已 active，确认后可写入
    const wired = await putSettings(clientA, {
      values: { 'knowledge.chunk_size': 4000 },
      advanced: true
    }).expect(200);
    expect(wired.body.data.values['knowledge.chunk_size']).toBe(4000);

    const invalid = await putSettings(clientA, { values: { 'writing.autosave_delay_ms': 50 } }).expect(422);
    expect(invalid.body.error.details.code).toBe('FEATURE_SETTING_INVALID');

    const lockedDelete = await deleteSetting(clientA, 'character.alias_max').expect(409);
    expect(lockedDelete.body.error.details.code).toBe('FEATURE_SETTING_READONLY');
  });

  it('空 values 与超过 65 键的 PUT 返回 422', async () => {
    await putSettings(clientA, { values: {} }).expect(422);
    const tooMany = Object.fromEntries(Array.from({ length: 66 }, (_, index) => [`writing.k${index}`, 1]));
    await putSettings(clientA, { values: tooMany }).expect(422);
  });

  it('跨作者隔离：A 的覆盖不影响 B', async () => {
    await putSettings(clientA, { values: { 'writing.autosave_delay_ms': 900 } }).expect(200);
    const resB = await getSettings(clientB).expect(200);
    expect(resB.body.data.values['writing.autosave_delay_ms']).toBe(300);
    expect(resB.body.data.overrides).toEqual({});
  });

  it('站点设置响应不暴露 feature_settings 列', async () => {
    await putSettings(clientA, { values: { 'writing.autosave_delay_ms': 600 } }).expect(200);
    const res = await request(app.getHttpServer())
      .get('/api/v1/site-config')
      .set('Cookie', [clientA.cookie, clientA.csrf])
      .expect(200);
    expect(res.body.data.config.feature_settings).toBeUndefined();
  });

  it('开关关闭：三端点 404 FEATURE_SETTINGS_PANEL_DISABLED', async () => {
    const { env } = await import('../src/config/env');
    env.FEATURE_SETTINGS_PANEL = false;
    try {
      const res = await getSettings(clientA).expect(404);
      expect(res.body.error.details.code).toBe('FEATURE_SETTINGS_PANEL_DISABLED');
      await putSettings(clientA, { values: { 'writing.autosave_delay_ms': 500 } }).expect(404);
      await deleteSetting(clientA, 'writing.autosave_delay_ms').expect(404);
    } finally {
      env.FEATURE_SETTINGS_PANEL = true;
    }
  });
});
