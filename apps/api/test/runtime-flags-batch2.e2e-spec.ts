import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { clearAuthTables, destroyTestDatabase, testDatabaseUrl } from './test-database';

const databaseUrl = testDatabaseUrl();
process.env.NODE_ENV = 'test';
process.env.DATABASE_URL = databaseUrl;

// 运行态开关治理第二阶段 E2E（灰度放量计划 §三「批次 2 · 只读后端能力」）：
// 七个端点门禁开关逐个验证「关闭态 404 → PUT 开启 → **不重启** 200 → DELETE 吊销 → 404」；
// KNOWLEDGE_PREVIEW 不是端点门禁（只决定列表/详情是否附带 preview/flags 字段），
// 证据相应为「字段缺失 → PUT → 字段出现 → DELETE → 字段消失」。
// 另加两条边界：批次 3 写路径（CHAPTER_NAV_BATCH）与批次 4 敏感开关（PLOT_CONSISTENCY_IGNORES）
// 本阶段仍是 env 直读，不随批次 2 放开；RUNTIME_FLAGS_ENABLED=false 时 env 是唯一来源。

interface Client {
  cookie: string;
  csrf: string;
  token: string;
  authorId: string;
}

describe('runtime-flags batch 2 read-only switches (real PostgreSQL)', () => {
  let app: INestApplication;
  let dataSource: DataSource;
  let migrationDataSource: DataSource;
  let owner: Client;
  let workId: string;
  let chapterId: string;
  let originalEnabled: boolean;
  let originalOwners: string[];

  const SWITCHES = [
    'PLOT_FORESHADOW',
    'PLOT_TIMELINE',
    'PLOT_CONSISTENCY',
    'PLOT_NODE_HEALTH',
    'CHAPTER_NAV_AGGREGATE',
    'CHAPTER_NAV_SEARCH',
    'CHAPTER_NAV_LINKAGE',
    'KNOWLEDGE_PREVIEW'
  ] as const;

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
    for (const key of SWITCHES) env[key] = false;
    await app.close();
    await destroyTestDatabase(migrationDataSource);
  }, 300_000);

  beforeEach(async () => {
    const { env } = await import('../src/config/env');
    env.RUNTIME_FLAGS_ENABLED = true;
    for (const key of SWITCHES) env[key] = false;
    env.CHAPTER_NAV_BATCH = false;
    env.PLOT_CONSISTENCY_IGNORES = false;
    await clearAuthTables(dataSource);
    await dataSource.query('DELETE FROM runtime_flag_audits');
    await dataSource.query('DELETE FROM runtime_flags');
    owner = await bootstrapClient();
    env.RUNTIME_FLAGS_OWNER_IDS = [owner.authorId];

    // 作品经真实接口创建：同时拿到首章 id（CHAPTER_NAV_LINKAGE 需要真实章节）
    const work = await post(owner, '/api/v1/works', { title: '批次 2 只读开关作品', description: '' }).expect(201);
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
      email: `runtime-flags-batch2-${randomUUID()}@example.com`,
      display_name: 'Runtime Batch2',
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

  // 七个端点门禁开关：关闭态错误码沿用各模块既有常量，不新增码
  const gateCases: Array<{ flagKey: string; code: string; call: () => request.Test }> = [
    {
      flagKey: 'PLOT_FORESHADOW',
      code: 'PLOT_FORESHADOW_DISABLED',
      call: () => get(owner, `/api/v1/works/${workId}/foreshadows`)
    },
    {
      flagKey: 'PLOT_TIMELINE',
      code: 'PLOT_TIMELINE_DISABLED',
      call: () => get(owner, `/api/v1/works/${workId}/timeline`)
    },
    {
      flagKey: 'PLOT_CONSISTENCY',
      code: 'PLOT_CONSISTENCY_DISABLED',
      call: () => get(owner, `/api/v1/works/${workId}/consistency/runs`)
    },
    {
      flagKey: 'PLOT_NODE_HEALTH',
      code: 'PLOT_NODE_HEALTH_DISABLED',
      call: () => get(owner, `/api/v1/works/${workId}/plot-tree/health`)
    },
    {
      flagKey: 'CHAPTER_NAV_AGGREGATE',
      code: 'CHAPTER_NAV_DISABLED',
      call: () => get(owner, `/api/v1/works/${workId}/navigation`)
    },
    {
      flagKey: 'CHAPTER_NAV_SEARCH',
      code: 'CHAPTER_NAV_SEARCH_DISABLED',
      call: () => get(owner, `/api/v1/works/${workId}/search?q=${encodeURIComponent('第一章')}`)
    },
    {
      flagKey: 'CHAPTER_NAV_LINKAGE',
      code: 'CHAPTER_NAV_LINKAGE_DISABLED',
      call: () => get(owner, `/api/v1/works/${workId}/chapters/${chapterId}/context`)
    }
  ];

  for (const testCase of gateCases) {
    it(`${testCase.flagKey}：关闭 404 → PUT 开启 → 不重启 200 → DELETE → 404`, async () => {
      const before = await testCase.call().expect(404);
      expect(before.body.error.details.code).toBe(testCase.code);

      const created = await putFlag(owner, {
        flag_key: testCase.flagKey,
        scope_type: 'work',
        scope_id: workId,
        enabled: true,
        reason: `批次 2 试点开启 ${testCase.flagKey}`
      }).expect(200);
      expect(created.body.data.row).toMatchObject({
        flag_key: testCase.flagKey,
        scope_type: 'work',
        scope_id: workId,
        enabled: true,
        status: 'active'
      });

      // 不重启、不 reload：下一个请求直接 200
      await testCase.call().expect(200);

      const revoked = await deleteFlag(owner, created.body.data.row.id, { reason: '批次 2 回滚' }).expect(200);
      expect(revoked.body.data.row).toMatchObject({ status: 'revoked' });

      const closed = await testCase.call().expect(404);
      expect(closed.body.error.details.code).toBe(testCase.code);
    });
  }

  it('KNOWLEDGE_PREVIEW：字段缺失 → PUT → 不重启字段出现 → DELETE → 字段消失', async () => {
    await post(owner, '/api/v1/knowledge/entries', {
      scope: 'global',
      title: '批次 2 预览条目',
      text: '批次 2 预览条目正文。'
    }).expect(201);

    const closed = await get(owner, '/api/v1/knowledge/entries?scope=global').expect(200);
    expect(closed.body.data.items[0].preview).toBeUndefined();
    expect(closed.body.data.items[0].flags).toBeUndefined();

    const created = await putFlag(owner, {
      flag_key: 'KNOWLEDGE_PREVIEW',
      scope_type: 'author',
      scope_id: owner.authorId,
      enabled: true,
      reason: '批次 2 预览字段试点'
    }).expect(200);

    // 不重启：同一作者的下一次列表立刻带上 preview/flags
    const opened = await get(owner, '/api/v1/knowledge/entries?scope=global').expect(200);
    expect(opened.body.data.items[0].preview).toBeTruthy();
    expect(Array.isArray(opened.body.data.items[0].flags)).toBe(true);

    await deleteFlag(owner, created.body.data.row.id, { reason: '批次 2 预览回滚' }).expect(200);

    const closedAgain = await get(owner, '/api/v1/knowledge/entries?scope=global').expect(200);
    expect(closedAgain.body.data.items[0].preview).toBeUndefined();
    expect(closedAgain.body.data.items[0].flags).toBeUndefined();
  });

  it('范围边界：批次 3 的 CHAPTER_NAV_BATCH 与批次 4 的 PLOT_CONSISTENCY_IGNORES 仍按 env 判定', async () => {
    const { env } = await import('../src/config/env');
    // 打开 PLOT_CONSISTENCY 的运行态覆盖，但不能连带放开同模块的敏感开关
    await putFlag(owner, {
      flag_key: 'PLOT_CONSISTENCY',
      scope_type: 'work',
      scope_id: workId,
      enabled: true,
      reason: '范围边界：只开只读开关'
    }).expect(200);

    const ignores = await get(owner, `/api/v1/works/${workId}/consistency/ignores`).expect(404);
    expect(ignores.body.error.details.code).toBe('PLOT_CONSISTENCY_IGNORES_DISABLED');

    // 批次 3 写路径：即便运行态开关表里写了行，也不影响 env 直读的批量端点
    await putFlag(owner, {
      flag_key: 'CHAPTER_NAV_BATCH',
      scope_type: 'work',
      scope_id: workId,
      enabled: true,
      reason: '范围边界：批次 3 未接线'
    }).expect(200);
    const batch = await patch(owner, `/api/v1/works/${workId}/chapters/batch`, {
      action: 'rename_sequential',
      ids: [chapterId],
      dry_run: true,
      payload: { start: 1 }
    }).expect(404);
    expect(batch.body.error.details.code).toBe('CHAPTER_NAV_BATCH_DISABLED');

    // 反过来：env 打开即生效（证明这两个调用点仍是 env 唯一来源）
    env.PLOT_CONSISTENCY_IGNORES = true;
    env.CHAPTER_NAV_BATCH = true;
    try {
      await get(owner, `/api/v1/works/${workId}/consistency/ignores`).expect(200);
      await patch(owner, `/api/v1/works/${workId}/chapters/batch`, {
        action: 'rename_sequential',
        ids: [chapterId],
        dry_run: true,
        payload: { start: 1 }
      }).expect(200);
    } finally {
      env.PLOT_CONSISTENCY_IGNORES = false;
      env.CHAPTER_NAV_BATCH = false;
    }
  });

  it('RUNTIME_FLAGS_ENABLED=false：env 是唯一来源，覆盖行不参与判定', async () => {
    const { env } = await import('../src/config/env');
    await putFlag(owner, {
      flag_key: 'PLOT_TIMELINE',
      scope_type: 'author',
      scope_id: owner.authorId,
      enabled: true,
      reason: '关闭态回归：覆盖行不应生效'
    }).expect(200);

    env.RUNTIME_FLAGS_ENABLED = false;
    try {
      // env 仍为 false → 404（证明没有读运行态覆盖表）
      const closed = await get(owner, `/api/v1/works/${workId}/timeline`).expect(404);
      expect(closed.body.error.details.code).toBe('PLOT_TIMELINE_DISABLED');

      env.PLOT_TIMELINE = true;
      await get(owner, `/api/v1/works/${workId}/timeline`).expect(200);
    } finally {
      env.RUNTIME_FLAGS_ENABLED = true;
      env.PLOT_TIMELINE = false;
    }
  });
});
