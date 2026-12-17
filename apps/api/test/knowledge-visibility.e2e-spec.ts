// W18 T06 作品私有条目 e2e（真实 PostgreSQL）
// 覆盖：开关关闭 404 与旧口径；私有创建/全局列表过滤/作品库可见/详情越权 404；
//       私有不可被引用；切换可见性 confirm 校验与审计后全局可见。
import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { clearAuthTables, destroyTestDatabase, testDatabaseUrl } from './test-database';

const databaseUrl = testDatabaseUrl();
process.env.NODE_ENV = 'test';
process.env.DATABASE_URL = databaseUrl;

describe('knowledge work-private visibility (W18 T06, real PostgreSQL)', () => {
  let app: INestApplication;
  let dataSource: DataSource;
  let migrationDataSource: DataSource;
  let session: { cookie: string; csrf: string; token: string };
  let authorId: string;
  let workId: string;
  let originalFlag: boolean;

  beforeAll(async () => {
    const [{ AppModule }, { configureApp }, { createDataSource }, { env }] = await Promise.all([
      import('../src/app.module'),
      import('../src/app.setup'),
      import('../src/database/data-source'),
      import('../src/config/env')
    ]);
    originalFlag = env.KNOWLEDGE_WORK_PRIVATE;
    env.KNOWLEDGE_WORK_PRIVATE = false;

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
    const { env } = await import('../src/config/env');
    env.KNOWLEDGE_WORK_PRIVATE = originalFlag;
    await app.close();
    await destroyTestDatabase(migrationDataSource);
  });

  async function bootstrap(): Promise<void> {
    const [{ AuthorEntity }, { PasswordService }] = await Promise.all([
      import('../src/database/author.entity'),
      import('../src/auth/password.service')
    ]);
    const passwordHash = await new PasswordService().hash('correct horse');
    const author = await dataSource.getRepository(AuthorEntity).save({
      email: `visibility-e2e-${randomUUID()}@example.com`,
      display_name: 'Visibility Author',
      password_hash: passwordHash
    });
    authorId = author.id;
    const rows: Array<{ id: string }> = await dataSource.query(
      `INSERT INTO works (id, author_id, title) VALUES (gen_random_uuid(), $1, '私有条目测试作品') RETURNING id`,
      [authorId]
    );
    workId = rows[0]!.id;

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
  }

  const get = (url: string) =>
    request(app.getHttpServer()).get(url).set('Cookie', [session.cookie, session.csrf]);
  const post = (url: string, body: unknown = {}) =>
    request(app.getHttpServer())
      .post(url)
      .set('Cookie', [session.cookie, session.csrf])
      .set('x-csrf-token', session.token)
      .send(body as object);
  const put = (url: string, body: unknown) =>
    request(app.getHttpServer())
      .put(url)
      .set('Cookie', [session.cookie, session.csrf])
      .set('x-csrf-token', session.token)
      .send(body as object);

  async function addGlobal(title: string): Promise<string> {
    const created = await post('/api/v1/knowledge/entries', { scope: 'global', title, text: `${title} 正文。` }).expect(201);
    return created.body.data.id as string;
  }

  async function addPrivate(title: string): Promise<string> {
    const created = await post('/api/v1/knowledge/entries', {
      scope: 'work',
      work_id: workId,
      visibility: 'work',
      title,
      text: `${title} 私有正文。`
    }).expect(201);
    return created.body.data.id as string;
  }

  it('开关关闭：切换可见性 404，visibility 入参被忽略（旧口径）', async () => {
    const created = await post('/api/v1/knowledge/entries', {
      scope: 'global',
      visibility: 'work',
      home_work_id: workId,
      title: '开关关闭条目',
      text: '开关关闭时按旧口径创建。'
    }).expect(201);
    expect(created.body.data).toMatchObject({ visibility: 'global', home_work_id: null });

    await put(`/api/v1/knowledge/entries/${created.body.data.id}/visibility`, {
      visibility: 'work',
      home_work_id: workId,
      confirm: true
    }).expect(404);
  });

  it('私有条目只在作品库可见、全局列表过滤、无 work_id 详情 404、不可被引用', async () => {
    const { env } = await import('../src/config/env');
    env.KNOWLEDGE_WORK_PRIVATE = true;
    try {
      await addGlobal('全局可见条目');
      const privateId = await addPrivate('作品私有条目');

      const globalList = await get('/api/v1/knowledge/entries?scope=global').expect(200);
      expect(globalList.body.data.items.map((item: { id: string }) => item.id)).not.toContain(privateId);

      const workList = await get(`/api/v1/knowledge/entries?scope=work&work_id=${workId}`).expect(200);
      expect(workList.body.data.items.map((item: { id: string }) => item.id)).toContain(privateId);

      await get(`/api/v1/knowledge/entries/${privateId}`).expect(404);
      const detail = await get(`/api/v1/knowledge/entries/${privateId}?work_id=${workId}`).expect(200);
      expect(detail.body.data).toMatchObject({ visibility: 'work', home_work_id: workId });

      const refs = await post(`/api/v1/works/${workId}/knowledge/refs`, {
        entry_ids: [privateId]
      }).expect(201);
      expect(refs.body.data).toEqual([]);
    } finally {
      env.KNOWLEDGE_WORK_PRIVATE = false;
    }
  });

  it('切换可见性需 confirm，私有转全局后进入全局列表并写审计', async () => {
    const { env } = await import('../src/config/env');
    env.KNOWLEDGE_WORK_PRIVATE = true;
    try {
      const privateId = await addPrivate('待转全局条目');

      await put(`/api/v1/knowledge/entries/${privateId}/visibility`, {
        visibility: 'global'
      }).expect(422);
      // 全局条目转私有缺 home_work_id → 400（私有条目自身重复切换是幂等）
      const globalId = await addGlobal('缺作品条目');
      await put(`/api/v1/knowledge/entries/${globalId}/visibility`, {
        visibility: 'work',
        confirm: true
      }).expect(400);

      const switched = await put(`/api/v1/knowledge/entries/${privateId}/visibility`, {
        visibility: 'global',
        confirm: true
      }).expect(200);
      expect(switched.body.data).toMatchObject({
        id: privateId,
        visibility: 'global',
        home_work_id: null,
        library_scope: 'global'
      });

      const globalList = await get('/api/v1/knowledge/entries?scope=global').expect(200);
      expect(globalList.body.data.items.map((item: { id: string }) => item.id)).toContain(privateId);

      const audit: Array<{ action: string; detail: Record<string, unknown> }> = await dataSource.query(
        `SELECT action, detail FROM audit_logs WHERE target_id = $1 AND action = 'knowledge_visibility_change'`,
        [privateId]
      );
      expect(audit).toHaveLength(1);
      expect(audit[0]!.detail).toMatchObject({ from: 'work', to: 'global' });
    } finally {
      env.KNOWLEDGE_WORK_PRIVATE = false;
    }
  });
});
