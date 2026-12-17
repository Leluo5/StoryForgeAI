// W18 T07 灰度三开关独立关闭矩阵（真实 PostgreSQL）
// 口径（知识库强化设计-P1P2 §六 回滚）：KNOWLEDGE_MERGE_SUGGESTIONS / KNOWLEDGE_PREVIEW /
// KNOWLEDGE_WORK_PRIVATE 默认全关，可单独开启；任一开关开启不影响另外两个的关闭态，
// 关闭态端点统一 404、预览字段不下发、作品私有条目不可建不可切。
import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { clearAuthTables, destroyTestDatabase, testDatabaseUrl } from './test-database';

const databaseUrl = testDatabaseUrl();
process.env.NODE_ENV = 'test';
process.env.DATABASE_URL = databaseUrl;

describe('knowledge grayscale switches (W18 T07, real PostgreSQL)', () => {
  let app: INestApplication;
  let dataSource: DataSource;
  let migrationDataSource: DataSource;
  let session: { cookie: string; csrf: string; token: string };
  let authorId: string;
  let workId: string;

  beforeAll(async () => {
    const [{ AppModule }, { configureApp }, { createDataSource }, { env }] = await Promise.all([
      import('../src/app.module'),
      import('../src/app.setup'),
      import('../src/database/data-source'),
      import('../src/config/env')
    ]);
    env.KNOWLEDGE_MERGE_SUGGESTIONS = false;
    env.KNOWLEDGE_PREVIEW = false;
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
    const { env } = await import('../src/config/env');
    env.KNOWLEDGE_MERGE_SUGGESTIONS = false;
    env.KNOWLEDGE_PREVIEW = false;
    env.KNOWLEDGE_WORK_PRIVATE = false;
    await clearAuthTables(dataSource);
    await bootstrap();
  });

  afterAll(async () => {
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
      email: `grayscale-e2e-${randomUUID()}@example.com`,
      display_name: 'Grayscale Author',
      password_hash: passwordHash
    });
    authorId = author.id;
    const rows: Array<{ id: string }> = await dataSource.query(
      `INSERT INTO works (id, author_id, title) VALUES (gen_random_uuid(), $1, '灰度测试作品') RETURNING id`,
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

  async function addEntry(title: string): Promise<string> {
    const created = await post('/api/v1/knowledge/entries', {
      scope: 'global',
      title,
      text: `${title} 正文内容。`
    }).expect(201);
    return created.body.data.id as string;
  }

  it('三开关全关：预览字段不下发，生命周期与私有端点 404', async () => {
    await addEntry('全关条目');

    const list = await get('/api/v1/knowledge/entries?scope=global').expect(200);
    expect(list.body.data.items[0].preview).toBeUndefined();
    expect(list.body.data.items[0].flags).toBeUndefined();
    await get('/api/v1/knowledge/merge-suggestions').expect(404);
    await put(`/api/v1/knowledge/entries/${list.body.data.items[0].id}/visibility`, {
      visibility: 'global',
      confirm: true
    }).expect(404);
  });

  it('仅开预览：列表出现 preview/flags，另两开关保持关闭（404）', async () => {
    const { env } = await import('../src/config/env');
    env.KNOWLEDGE_PREVIEW = true;
    try {
      await addEntry('预览条目');
      const list = await get('/api/v1/knowledge/entries?scope=global').expect(200);
      expect(list.body.data.items[0].preview).toBeTruthy();
      expect(Array.isArray(list.body.data.items[0].flags)).toBe(true);

      await get('/api/v1/knowledge/merge-suggestions').expect(404);
      await put(`/api/v1/knowledge/entries/${list.body.data.items[0].id}/visibility`, {
        visibility: 'global',
        confirm: true
      }).expect(404);
    } finally {
      env.KNOWLEDGE_PREVIEW = false;
    }
  });

  it('仅开生命周期：合并端点可用，预览字段仍不下发、私有端点 404', async () => {
    const { env } = await import('../src/config/env');
    env.KNOWLEDGE_MERGE_SUGGESTIONS = true;
    try {
      await addEntry('生命周期条目');
      const list = await get('/api/v1/knowledge/entries?scope=global').expect(200);
      expect(list.body.data.items[0].preview).toBeUndefined();
      expect(list.body.data.items[0].flags).toBeUndefined();

      await get('/api/v1/knowledge/merge-suggestions').expect(200);
      await post('/api/v1/knowledge/maintenance/cleanup-refs', {}).expect(200);
      await put(`/api/v1/knowledge/entries/${list.body.data.items[0].id}/visibility`, {
        visibility: 'global',
        confirm: true
      }).expect(404);
    } finally {
      env.KNOWLEDGE_MERGE_SUGGESTIONS = false;
    }
  });

  it('仅开私有条目：私有创建与过滤生效，预览与生命周期保持关闭', async () => {
    const { env } = await import('../src/config/env');
    env.KNOWLEDGE_WORK_PRIVATE = true;
    try {
      await addEntry('全局条目');
      const privateEntry = await post('/api/v1/knowledge/entries', {
        scope: 'work',
        work_id: workId,
        visibility: 'work',
        title: '私有条目',
        text: '私有条目正文。'
      }).expect(201);

      const globalList = await get('/api/v1/knowledge/entries?scope=global').expect(200);
      expect(globalList.body.data.items.map((item: { id: string }) => item.id)).not.toContain(
        privateEntry.body.data.id
      );
      expect(globalList.body.data.items[0].preview).toBeUndefined();
      await get('/api/v1/knowledge/merge-suggestions').expect(404);
    } finally {
      env.KNOWLEDGE_WORK_PRIVATE = false;
    }
  });
});
