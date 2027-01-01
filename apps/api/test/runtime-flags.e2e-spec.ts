import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { clearAuthTables, destroyTestDatabase, testDatabaseUrl } from './test-database';

const databaseUrl = testDatabaseUrl();
process.env.NODE_ENV = 'test';
process.env.DATABASE_URL = databaseUrl;

// 运行态开关治理 API E2E（技术方案 v1.0 §七「API E2E」全部项 + §9.1 B6 试点证据）：
// ① PLOT_FORESHADOW：PUT 后**不重启**直接 200；吊销 → 404 + PLOT_FORESHADOW_DISABLED；
// ② 权限：非 owner PUT → 403；
// ③ 敏感开关 global → 422；
// ④ effective 返回 warnings，且与 env / 覆盖一致；台账 JSON/CSV、审计行数一致。

interface Client {
  cookie: string;
  csrf: string;
  token: string;
  authorId: string;
}

describe('runtime-flags endpoints (real PostgreSQL)', () => {
  let app: INestApplication;
  let dataSource: DataSource;
  let migrationDataSource: DataSource;
  let owner: Client;
  let other: Client;
  let workId: string;
  let originalEnabled: boolean;
  let originalOwners: string[];
  let originalForeshadow: boolean;

  beforeAll(async () => {
    const [{ AppModule }, { configureApp }, { createDataSource }, { env }] = await Promise.all([
      import('../src/app.module'),
      import('../src/app.setup'),
      import('../src/database/data-source'),
      import('../src/config/env')
    ]);
    originalEnabled = env.RUNTIME_FLAGS_ENABLED;
    originalOwners = [...env.RUNTIME_FLAGS_OWNER_IDS];
    originalForeshadow = env.PLOT_FORESHADOW;
    env.RUNTIME_FLAGS_ENABLED = true;
    env.RUNTIME_FLAGS_TTL_MS = 5000;
    env.PLOT_FORESHADOW = false;

    migrationDataSource = createDataSource(databaseUrl);
    if (!migrationDataSource.isInitialized) await migrationDataSource.initialize();
    await migrationDataSource.runMigrations();
    await clearAuthTables(migrationDataSource);
    await migrationDataSource.query('DELETE FROM runtime_flag_audits');
    await migrationDataSource.query('DELETE FROM runtime_flags');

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
    env.PLOT_FORESHADOW = originalForeshadow;
    await app.close();
    await destroyTestDatabase(migrationDataSource);
  }, 300_000);

  beforeEach(async () => {
    const { env } = await import('../src/config/env');
    env.RUNTIME_FLAGS_ENABLED = true;
    env.PLOT_FORESHADOW = false;
    await clearAuthTables(dataSource);
    await dataSource.query('DELETE FROM runtime_flag_audits');
    await dataSource.query('DELETE FROM runtime_flags');
    owner = await bootstrapClient('owner');
    other = await bootstrapClient('guest');
    env.RUNTIME_FLAGS_OWNER_IDS = [owner.authorId];
    const { WorkService } = await import('../src/writing/work.service');
    const created = await new WorkService(dataSource).create(owner.authorId, {
      title: '运行态开关试点作品',
      description: 'E2E'
    });
    workId = created.work.id;
  });

  async function bootstrapClient(label: string): Promise<Client> {
    const [{ AuthorEntity }, { PasswordService }] = await Promise.all([
      import('../src/database/author.entity'),
      import('../src/auth/password.service')
    ]);
    const passwordHash = await new PasswordService().hash('correct horse');
    const author = await dataSource.getRepository(AuthorEntity).save({
      email: `runtime-flags-${label}-${randomUUID()}@example.com`,
      display_name: `Runtime ${label}`,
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

  const putFlag = (client: Client, body: unknown) =>
    request(app.getHttpServer())
      .put('/api/v1/runtime-flags')
      .set('Cookie', [client.cookie, client.csrf])
      .set('x-csrf-token', client.token)
      .send(body as object);

  const deleteFlag = (client: Client, id: string, body: unknown) =>
    request(app.getHttpServer())
      .delete(`/api/v1/runtime-flags/${id}`)
      .set('Cookie', [client.cookie, client.csrf])
      .set('x-csrf-token', client.token)
      .send(body as object);

  const listForeshadows = (client: Client) =>
    request(app.getHttpServer())
      .get(`/api/v1/works/${workId}/foreshadows`)
      .set('Cookie', [client.cookie, client.csrf]);

  it('权限：未登录 401、非 owner 403、缺 CSRF 403', async () => {
    await request(app.getHttpServer())
      .put('/api/v1/runtime-flags')
      .send({ flag_key: 'PLOT_FORESHADOW', scope_type: 'global', enabled: true, reason: '未登录写入' })
      .expect(401);

    const forbidden = await putFlag(other, {
      flag_key: 'PLOT_FORESHADOW',
      scope_type: 'work',
      scope_id: workId,
      enabled: true,
      reason: '非 owner 写入'
    }).expect(403);
    expect(forbidden.body.error.details.code).toBe('RUNTIME_FLAG_FORBIDDEN');

    await request(app.getHttpServer())
      .put('/api/v1/runtime-flags')
      .set('Cookie', [owner.cookie, owner.csrf])
      .set('x-csrf-token', '')
      .send({ flag_key: 'PLOT_FORESHADOW', scope_type: 'work', scope_id: workId, enabled: true, reason: '缺 CSRF' })
      .expect(403);
  });

  it('会话响应 runtime_flags_owner：owner 为 true、非 owner 为 false、关闭态恒 false（T3.1 / T3.4）', async () => {
    const { env } = await import('../src/config/env');
    const sessionOf = (client: Client) =>
      request(app.getHttpServer()).get('/api/v1/auth/session').set('Cookie', [client.cookie, client.csrf]);

    // 开启态：名单成员 true，其他作者 false
    const ownerSession = await sessionOf(owner).expect(200);
    expect(ownerSession.body.data.runtime_flags_owner).toBe(true);
    const otherSession = await sessionOf(other).expect(200);
    expect(otherSession.body.data.runtime_flags_owner).toBe(false);

    // 登录 / 登录或注册的响应与 /auth/session 同口径（新账号不在名单内）
    const registered = await request(app.getHttpServer())
      .post('/api/v1/auth/login-or-register')
      .send({ email: `runtime-flags-fresh-${randomUUID()}@example.com`, password: 'correct horse' })
      .expect(200);
    expect(registered.body.data.runtime_flags_owner).toBe(false);

    // 关闭态：owner 会话也回 false（前端据此零请求）；
    // 非 owner 访问受守卫端点先被 Guard 挡成 403（Guard 先于 handler 的 404 判定——记录现状，不改变语义）
    env.RUNTIME_FLAGS_ENABLED = false;
    try {
      const closedOwner = await sessionOf(owner).expect(200);
      expect(closedOwner.body.data.runtime_flags_owner).toBe(false);
      const forbidden = await request(app.getHttpServer())
        .get('/api/v1/runtime-flags/ledger')
        .set('Cookie', [other.cookie, other.csrf])
        .expect(403);
      expect(forbidden.body.error.details.code).toBe('RUNTIME_FLAG_FORBIDDEN');
    } finally {
      env.RUNTIME_FLAGS_ENABLED = true;
    }
  });

  it('试点闭环：PUT 后不重启直接 200，吊销后 404 + PLOT_FORESHADOW_DISABLED', async () => {
    const before = await listForeshadows(owner).expect(404);
    expect(before.body.error.details.code).toBe('PLOT_FORESHADOW_DISABLED');

    const created = await putFlag(owner, {
      flag_key: 'PLOT_FORESHADOW',
      scope_type: 'work',
      scope_id: workId,
      enabled: true,
      reason: '试点作品开启伏笔台账'
    }).expect(200);
    expect(created.body.data.row).toMatchObject({
      flag_key: 'PLOT_FORESHADOW',
      scope_type: 'work',
      scope_id: workId,
      enabled: true,
      status: 'active'
    });

    // 不重启、不 reload：另一个请求立刻看到 200
    const opened = await listForeshadows(owner).expect(200);
    expect(opened.body.data.items ?? opened.body.data).toBeDefined();

    const revoked = await deleteFlag(owner, created.body.data.row.id, { reason: '试点回滚' }).expect(200);
    expect(revoked.body.data.row).toMatchObject({ status: 'revoked' });

    const closed = await listForeshadows(owner).expect(404);
    expect(closed.body.error.details.code).toBe('PLOT_FORESHADOW_DISABLED');
  });

  it('effective：覆盖与 env 合成、warnings 含 RUNTIME_ON_ENV_OFF，敏感开关标记正确', async () => {
    await putFlag(owner, {
      flag_key: 'PLOT_FORESHADOW',
      scope_type: 'author',
      scope_id: owner.authorId,
      enabled: true,
      reason: '作者维度开启伏笔'
    }).expect(200);

    const effective = await request(app.getHttpServer())
      .get('/api/v1/runtime-flags/effective')
      .set('Cookie', [owner.cookie, owner.csrf])
      .expect(200);
    const data = effective.body.data;
    expect(data.enabled).toBe(true);
    expect(data.forced_env).toBe(false);
    const foreshadow = data.flags.find((flag: { flag_key: string }) => flag.flag_key === 'PLOT_FORESHADOW');
    expect(foreshadow).toMatchObject({
      web_flag: 'plot.foreshadow',
      kind: 'dual',
      env_value: false,
      effective_value: true,
      scope: 'author',
      overridden: true
    });
    expect(
      data.warnings.map((warning: { code: string; flag_key: string | null }) => `${warning.code}:${warning.flag_key}`)
    ).toContain('RUNTIME_ON_ENV_OFF:PLOT_FORESHADOW');
    const annotation = data.flags.find((flag: { flag_key: string }) => flag.flag_key === 'ANNOTATION_LAYER');
    expect(annotation.sensitive).toBe(true);
  });

  it('敏感开关：global 422、开启缺到期 422、一次只开一个 409', async () => {
    const global = await putFlag(owner, {
      flag_key: 'CHARACTER_MEMORY',
      scope_type: 'global',
      enabled: true,
      reason: '敏感开关走 global',
      expires_at: new Date(Date.now() + 60 * 60 * 1000).toISOString()
    }).expect(422);
    expect(global.body.error.details.code).toBe('RUNTIME_FLAG_SENSITIVE_GLOBAL_FORBIDDEN');

    const noExpiry = await putFlag(owner, {
      flag_key: 'CHARACTER_MEMORY',
      scope_type: 'work',
      scope_id: workId,
      enabled: true,
      reason: '缺到期时间'
    }).expect(422);
    expect(noExpiry.body.error.details.code).toBe('RUNTIME_FLAG_EXPIRY_REQUIRED');

    await putFlag(owner, {
      flag_key: 'CHARACTER_MEMORY',
      scope_type: 'work',
      scope_id: workId,
      enabled: true,
      reason: '真实调用观察',
      expires_at: new Date(Date.now() + 60 * 60 * 1000).toISOString()
    }).expect(200);

    const conflict = await putFlag(owner, {
      flag_key: 'AI_SUBGRAPH_INJECTION',
      scope_type: 'author',
      scope_id: owner.authorId,
      enabled: true,
      reason: '第二个敏感开关',
      expires_at: new Date(Date.now() + 60 * 60 * 1000).toISOString()
    }).expect(409);
    expect(conflict.body.error.details.code).toBe('RUNTIME_FLAG_SENSITIVE_CONFLICT');
  });

  it('台账 JSON / CSV 与审计：3 次变更 → 审计恰 3 行', async () => {
    const first = await putFlag(owner, {
      flag_key: 'PLOT_FORESHADOW',
      scope_type: 'work',
      scope_id: workId,
      enabled: true,
      reason: '台账用例一'
    }).expect(200);
    await putFlag(owner, {
      flag_key: 'PLOT_TIMELINE',
      scope_type: 'author',
      scope_id: owner.authorId,
      enabled: true,
      percent: 30,
      reason: '台账用例二'
    }).expect(200);
    await deleteFlag(owner, first.body.data.row.id, { reason: '台账用例三' }).expect(200);

    const ledger = await request(app.getHttpServer())
      .get('/api/v1/runtime-flags/ledger')
      .set('Cookie', [owner.cookie, owner.csrf])
      .expect(200);
    expect(ledger.body.data.rows).toHaveLength(2);
    expect(ledger.body.data.rows.map((row: { status: string }) => row.status).sort()).toEqual(['active', 'revoked']);

    const csv = await request(app.getHttpServer())
      .get('/api/v1/runtime-flags/ledger?format=csv')
      .set('Cookie', [owner.cookie, owner.csrf])
      .expect(200);
    expect(csv.headers['content-type']).toContain('text/csv');
    expect(csv.text.split('\n')[0]).toBe(
      'id,flag_key,scope_type,scope_id,percent,enabled,reason,created_by,created_at,expires_at,revoked_at,status'
    );
    expect(csv.text.trim().split('\n')).toHaveLength(3);

    const audits = await request(app.getHttpServer())
      .get('/api/v1/runtime-flags/audits?limit=50')
      .set('Cookie', [owner.cookie, owner.csrf])
      .expect(200);
    expect(audits.body.data.total).toBe(3);
    expect(audits.body.data.rows.map((row: { action: string }) => row.action)).toEqual([
      'revoke',
      'create',
      'create'
    ]);
  });

  it('reload 与 force-env：仅 owner 可用，reload 返回版本号，force-env 后 effective 回 env', async () => {
    await putFlag(owner, {
      flag_key: 'PLOT_FORESHADOW',
      scope_type: 'author',
      scope_id: owner.authorId,
      enabled: true,
      reason: 'force-env 用例'
    }).expect(200);

    const reloaded = await request(app.getHttpServer())
      .post('/api/v1/runtime-flags/reload')
      .set('Cookie', [owner.cookie, owner.csrf])
      .set('x-csrf-token', owner.token)
      .send({ reason: '例行 reload' })
      .expect(200);
    expect(reloaded.body.data.reloaded).toBe(true);
    expect(reloaded.body.data.version).toBeGreaterThan(0);

    const forced = await request(app.getHttpServer())
      .post('/api/v1/runtime-flags/force-env')
      .set('Cookie', [owner.cookie, owner.csrf])
      .set('x-csrf-token', owner.token)
      .send({ reason: '应急回合 env' })
      .expect(200);
    expect(forced.body.data.forced_env).toBe(true);

    const effective = await request(app.getHttpServer())
      .get('/api/v1/runtime-flags/effective')
      .set('Cookie', [owner.cookie, owner.csrf])
      .expect(200);
    expect(effective.body.data.forced_env).toBe(true);
    const foreshadow = effective.body.data.flags.find(
      (flag: { flag_key: string }) => flag.flag_key === 'PLOT_FORESHADOW'
    );
    expect(foreshadow).toMatchObject({ scope: 'env', effective_value: false, overridden: false });
    expect(
      effective.body.data.warnings.map((warning: { code: string }) => warning.code)
    ).toContain('FORCED_ENV');
  });

  it('RUNTIME_FLAGS_ENABLED=false：全部端点 404（与端点不存在一致）', async () => {
    const { env } = await import('../src/config/env');
    env.RUNTIME_FLAGS_ENABLED = false;
    try {
      const effective = await request(app.getHttpServer())
        .get('/api/v1/runtime-flags/effective')
        .set('Cookie', [owner.cookie, owner.csrf])
        .expect(404);
      expect(effective.body.error.details.code).toBe('RUNTIME_FLAGS_DISABLED');
      await request(app.getHttpServer())
        .get('/api/v1/runtime-flags/ledger')
        .set('Cookie', [owner.cookie, owner.csrf])
        .expect(404);
      await putFlag(owner, {
        flag_key: 'PLOT_FORESHADOW',
        scope_type: 'work',
        scope_id: workId,
        enabled: true,
        reason: '关闭态写入'
      }).expect(404);
    } finally {
      env.RUNTIME_FLAGS_ENABLED = true;
    }
  });
});
