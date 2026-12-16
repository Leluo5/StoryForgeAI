// W18 T04 列表可扫读接口集成测试（真实 PostgreSQL）
// 真源：docs/01-产品与设计/知识库强化设计-P1P2.md §3.2–§3.4 / §六 回滚。
// 覆盖：KNOWLEDGE_PREVIEW 关闭时列表/详情不输出新字段；开启后列表与详情返回
//       preview / flags；90 天未引用无标签标 stale；结构化失败标 needs_review；
//       旧结构化结构降级为预览行。
import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { clearAuthTables, destroyTestDatabase, testDatabaseUrl } from './test-database';

const databaseUrl = testDatabaseUrl();
process.env.NODE_ENV = 'test';
process.env.DATABASE_URL = databaseUrl;

describe('knowledge entry preview/flags (W18, real PostgreSQL)', () => {
  let app: INestApplication;
  let dataSource: DataSource;
  let migrationDataSource: DataSource;
  let session: { cookie: string; csrf: string; token: string };
  let authorId: string;
  let originalFlag: boolean;

  beforeAll(async () => {
    const [{ AppModule }, { configureApp }, { createDataSource }, { env }] = await Promise.all([
      import('../src/app.module'),
      import('../src/app.setup'),
      import('../src/database/data-source'),
      import('../src/config/env')
    ]);
    originalFlag = env.KNOWLEDGE_PREVIEW;
    env.KNOWLEDGE_PREVIEW = false;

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
    env.KNOWLEDGE_PREVIEW = originalFlag;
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
      email: `knowledge-preview-${randomUUID()}@example.com`,
      display_name: 'Knowledge Preview Author',
      password_hash: passwordHash
    });
    authorId = author.id;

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

  const entriesUrl = '/api/v1/knowledge/entries';
  const get = (url: string) =>
    request(app.getHttpServer()).get(url).set('Cookie', [session.cookie, session.csrf]);
  const post = (url: string, body: unknown = {}) =>
    request(app.getHttpServer())
      .post(url)
      .set('Cookie', [session.cookie, session.csrf])
      .set('x-csrf-token', session.token)
      .send(body as object);
  const patch = (url: string, body: unknown = {}) =>
    request(app.getHttpServer())
      .patch(url)
      .set('Cookie', [session.cookie, session.csrf])
      .set('x-csrf-token', session.token)
      .send(body as object);

  const SUMMARY = '这是一段不少于一百字的文章摘要，用于验证服务端预览行按摘要优先展示，' +
    '同时确保契约的最小长度校验通过。摘要需要覆盖文章的核心观点、论证路径与适用场景，' +
    '并保证在列表与详情两处都能稳定复现同一段文本，避免前端二次计算带来的口径漂移。' +
    '补充说明：预览行只取前三条，超出部分不再渲染。';

  async function createArticleEntry(title: string): Promise<string> {
    const created = await post(entriesUrl, {
      scope: 'global',
      title,
      entry_type: 'article',
      text: '文章原文，用于结构化前的兜底展示。'
    }).expect(201);
    const entryId = created.body.data.id as string;
    await patch(`${entriesUrl}/${entryId}`, {
      structured: {
        entry_type: 'article',
        paragraphs: [],
        key_points: ['核心观点一', '核心观点二', '核心观点三'],
        summary: SUMMARY,
        tag_list: []
      }
    }).expect(200);
    return entryId;
  }

  it('开关关闭时列表与详情不输出 preview / flags（旧行为）', async () => {
    const entryId = await createArticleEntry('关闭态文章');

    const list = await get(`${entriesUrl}?scope=global`).expect(200);
    expect(list.body.data.items[0].preview).toBeUndefined();
    expect(list.body.data.items[0].flags).toBeUndefined();

    const detail = await get(`${entriesUrl}/${entryId}`).expect(200);
    expect(detail.body.data.preview).toBeUndefined();
    expect(detail.body.data.flags).toBeUndefined();
  });

  it('开启后列表与详情返回 11 类预览行与状态簇', async () => {
    const { env } = await import('../src/config/env');
    env.KNOWLEDGE_PREVIEW = true;
    try {
      const entryId = await createArticleEntry('开启态文章');

      const list = await get(`${entriesUrl}?scope=global`).expect(200);
      const item = list.body.data.items[0];
      expect(item.preview.type).toBe('article');
      expect(item.preview.lines).toHaveLength(3);
      expect(item.preview.lines[0].startsWith('这是一段不少于一百字')).toBe(true);
      expect(item.preview.lines[0].length).toBeLessThanOrEqual(120);
      expect(item.preview.lines[1]).toBe('核心观点一');
      expect(item.preview.lines[2]).toBe('核心观点二');
      expect(item.flags).toEqual([]);

      const detail = await get(`${entriesUrl}/${entryId}`).expect(200);
      expect(detail.body.data.preview.lines[0]).toBe(item.preview.lines[0]);
    } finally {
      env.KNOWLEDGE_PREVIEW = false;
    }
  });

  it('90 天未更新且无引用无标签标 stale，结构化失败标 needs_review', async () => {
    const entryId = await createArticleEntry('待整理文章');
    await dataSource.query(
      `UPDATE knowledge_entries
          SET updated_at = now() - interval '100 days',
              structure_status = 'failed'
        WHERE id = $1`,
      [entryId]
    );

    const { env } = await import('../src/config/env');
    env.KNOWLEDGE_PREVIEW = true;
    try {
      const list = await get(`${entriesUrl}?scope=global`).expect(200);
      expect(list.body.data.items[0].flags).toEqual(['stale', 'needs_review']);
    } finally {
      env.KNOWLEDGE_PREVIEW = false;
    }
  });

  it('旧结构化结构（sections）降级为预览行，不报错', async () => {
    const created = await post(entriesUrl, {
      scope: 'global',
      title: '旧结构文章',
      text: '旧结构原文。'
    }).expect(201);
    const entryId = created.body.data.id as string;
    await dataSource.query(
      `UPDATE knowledge_entries SET structured = $2 WHERE id = $1`,
      [entryId, JSON.stringify({ sections: [{ heading: '旧标题', content: '旧正文' }] })]
    );

    const { env } = await import('../src/config/env');
    env.KNOWLEDGE_PREVIEW = true;
    try {
      const detail = await get(`${entriesUrl}/${entryId}`).expect(200);
      expect(detail.body.data.preview.lines).toEqual(['旧标题', '旧正文']);
    } finally {
      env.KNOWLEDGE_PREVIEW = false;
    }
  });

  it('引用计数 >0 时输出 has_refs', async () => {
    const entryId = await createArticleEntry('被引用文章');
    const { WorkService } = await import('../src/writing/work.service');
    const workId = (await new WorkService(dataSource).create(authorId, { title: '预览引用作品', description: '' })).work.id;
    await post(`/api/v1/works/${workId}/knowledge/refs`, { entry_ids: [entryId] }).expect(201);

    const { env } = await import('../src/config/env');
    env.KNOWLEDGE_PREVIEW = true;
    try {
      const list = await get(`${entriesUrl}?scope=global`).expect(200);
      expect(list.body.data.items[0].ref_work_count).toBe(1);
      expect(list.body.data.items[0].flags).toContain('has_refs');
    } finally {
      env.KNOWLEDGE_PREVIEW = false;
    }
  });
});
