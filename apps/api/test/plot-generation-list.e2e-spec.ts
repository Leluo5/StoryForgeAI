import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { clearAuthTables, destroyTestDatabase, testDatabaseUrl } from './test-database';

const databaseUrl = testDatabaseUrl();
process.env.NODE_ENV = 'test';
process.env.DATABASE_URL = databaseUrl;

// D-4=A（剧情规格闭环 T3.1）自动建树草稿列表 GET /works/:workId/plot-tree/generations
// 覆盖：未登录 401、空列表、created_at 倒序与 page / page_size 分页、分页边界 422 与越界空页、
// status 逗号过滤、路由归属过滤（模板草稿 / 区间差异草稿不进列表）、node_count、
// 作品隔离（跨作者 404、同作者跨作品不可见）。草稿直接落库，不依赖队列与模型。

describe('plot generation draft list (D-4=A / T3.1, real PostgreSQL)', () => {
  let app: INestApplication;
  let dataSource: DataSource;
  let migrationDataSource: DataSource;
  let session: { cookie: string; csrf: string };
  let authorId: string;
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

  /** 建作者 + 登录 + 建作品；返回作者级会话与作品 id */
  async function createAuthorWithWork(label: string): Promise<{ session: { cookie: string; csrf: string }; authorId: string; workId: string }> {
    const [{ AuthorEntity }, { PasswordService }, { WorkService }] = await Promise.all([
      import('../src/database/author.entity'),
      import('../src/auth/password.service'),
      import('../src/writing/work.service')
    ]);
    const password = 'correct horse';
    const email = `plot-generation-list-${label}-${randomUUID()}@example.com`;
    const author = await dataSource.getRepository(AuthorEntity).save({
      email,
      display_name: `Generation List ${label}`,
      password_hash: await new PasswordService().hash(password)
    });
    const login = await request(app.getHttpServer())
      .post('/api/v1/auth/login')
      .send({ email, password })
      .expect(200);
    const cookies = (login.headers['set-cookie'] as unknown as string[]) ?? [];
    const created = await new WorkService(dataSource).create(author.id, {
      title: `草稿列表作品-${label}`,
      description: ''
    });
    return {
      session: {
        cookie: cookies.find((c) => c.startsWith('storyforge_session='))!.split(';')[0]!,
        csrf: cookies.find((c) => c.startsWith('storyforge_csrf='))!.split(';')[0]!
      },
      authorId: author.id,
      workId: created.work.id
    };
  }

  async function bootstrap(): Promise<void> {
    const primary = await createAuthorWithWork('primary');
    session = primary.session;
    authorId = primary.authorId;
    workId = primary.workId;
  }

  const listUrl = (id = workId) => `/api/v1/works/${id}/plot-tree/generations`;
  const get = (url: string, cookie: string = session.cookie) =>
    request(app.getHttpServer()).get(url).set('Cookie', [cookie]);

  interface DraftOptions {
    workId?: string;
    source?: string;
    status?: string;
    createdAt?: Date;
    nodes?: number;
    payload?: Record<string, unknown> | null;
    sourceRange?: Record<string, unknown>;
  }

  async function createDraft(options: DraftOptions = {}): Promise<string> {
    const id = randomUUID();
    const createdAt = options.createdAt ?? new Date();
    const nodes = options.nodes ?? 0;
    const payload =
      options.payload !== undefined
        ? options.payload
        : options.nodes === undefined
          ? null
          : {
              nodes: Array.from({ length: nodes }, (_, index) => ({
                title: `节点${index + 1}`,
                summary: '',
                content: ''
              }))
            };
    await dataSource.query(
      `INSERT INTO plot_generation_drafts
         (id, work_id, source, input_text, input_chapter_id, status, payload, source_range, created_at, updated_at)
       VALUES ($1, $2, $3, '大纲文本', NULL, $4, $5, $6, $7, $7)`,
      [
        id,
        options.workId ?? workId,
        options.source ?? 'outline',
        options.status ?? 'succeeded',
        payload === null ? null : JSON.stringify(payload),
        options.sourceRange ? JSON.stringify(options.sourceRange) : null,
        createdAt
      ]
    );
    return id;
  }

  it('未登录 401', async () => {
    await request(app.getHttpServer()).get(listUrl()).expect(401);
  });

  it('空列表返回空数组与默认分页', async () => {
    const response = await get(listUrl()).expect(200);
    expect(response.body.data).toEqual({ drafts: [], total: 0, page: 1, page_size: 20 });
  });

  it('按 created_at 倒序返回，并回显 page / page_size 与节点数', async () => {
    const now = Date.now();
    const oldest = await createDraft({ createdAt: new Date(now - 3 * 60 * 60 * 1000), nodes: 2 });
    const middle = await createDraft({ createdAt: new Date(now - 2 * 60 * 60 * 1000), status: 'pending' });
    const newest = await createDraft({ createdAt: new Date(now - 60 * 60 * 1000), status: 'committed', nodes: 5 });

    const first = await get(`${listUrl()}?page=1&page_size=2`).expect(200);
    expect(first.body.data.total).toBe(3);
    expect(first.body.data.page).toBe(1);
    expect(first.body.data.page_size).toBe(2);
    expect(first.body.data.drafts.map((draft: { id: string }) => draft.id)).toEqual([newest, middle]);
    const [newestDraft] = first.body.data.drafts;
    expect(newestDraft).toMatchObject({
      work_id: workId,
      source: 'outline',
      status: 'committed',
      node_count: 5
    });
    expect(typeof newestDraft.created_at).toBe('string');

    const second = await get(`${listUrl()}?page=2&page_size=2`).expect(200);
    expect(second.body.data.drafts.map((draft: { id: string }) => draft.id)).toEqual([oldest]);
    expect(second.body.data.drafts[0].node_count).toBe(2);
    // pending 草稿还没有 payload，节点数记 0
    expect(first.body.data.drafts[1].node_count).toBe(0);
  });

  it('分页边界：非法参数 422，越界页返回空列表且 total 不变', async () => {
    await createDraft({ nodes: 1 });
    await createDraft({ nodes: 1 });

    await get(`${listUrl()}?page=0`).expect(422);
    await get(`${listUrl()}?page_size=0`).expect(422);
    await get(`${listUrl()}?page_size=101`).expect(422);
    await get(`${listUrl()}?page=abc`).expect(422);
    await get(`${listUrl()}?status=bogus`).expect(422);

    const beyond = await get(`${listUrl()}?page=5&page_size=2`).expect(200);
    expect(beyond.body.data.drafts).toEqual([]);
    expect(beyond.body.data.total).toBe(2);

    const maxPageSize = await get(`${listUrl()}?page_size=100`).expect(200);
    expect(maxPageSize.body.data.page_size).toBe(100);
    expect(maxPageSize.body.data.drafts).toHaveLength(2);
  });

  it('status 过滤支持逗号多值，缺省时含已采纳 / 已丢弃', async () => {
    const pending = await createDraft({ status: 'pending' });
    const succeeded = await createDraft({ status: 'succeeded', nodes: 2 });
    const committed = await createDraft({ status: 'committed', nodes: 3 });
    const discarded = await createDraft({ status: 'discarded' });

    const all = await get(listUrl()).expect(200);
    expect(all.body.data.total).toBe(4);
    expect(all.body.data.drafts.map((draft: { id: string }) => draft.id)).toEqual(
      expect.arrayContaining([pending, succeeded, committed, discarded])
    );

    const mutable = await get(`${listUrl()}?status=pending,succeeded`).expect(200);
    expect(mutable.body.data.total).toBe(2);
    expect(mutable.body.data.drafts.map((draft: { id: string }) => draft.id)).toEqual(
      expect.arrayContaining([pending, succeeded])
    );

    const onlyDiscarded = await get(`${listUrl()}?status=discarded`).expect(200);
    expect(onlyDiscarded.body.data.drafts.map((draft: { id: string }) => draft.id)).toEqual([discarded]);
  });

  it('路由归属：模板草稿与区间差异草稿不进列表', async () => {
    const draft = await createDraft({ nodes: 1 });
    await createDraft({ source: 'template', nodes: 2 });
    await createDraft({
      source: 'novel_text',
      nodes: 1,
      sourceRange: { from_chapter_id: randomUUID(), to_chapter_id: randomUUID(), chapter_ids: [randomUUID()] }
    });

    const response = await get(listUrl()).expect(200);
    expect(response.body.data.total).toBe(1);
    expect(response.body.data.drafts.map((item: { id: string }) => item.id)).toEqual([draft]);
  });

  it('作品隔离：跨作者 404，同作者其他作品的草稿不可见', async () => {
    const mine = await createDraft({ nodes: 1 });
    const { WorkService } = await import('../src/writing/work.service');
    const otherWorkId = (
      await new WorkService(dataSource).create(authorId, { title: '另一个作品', description: '' })
    ).work.id;
    await createDraft({ workId: otherWorkId, nodes: 4 });

    const ownList = await get(listUrl()).expect(200);
    expect(ownList.body.data.drafts.map((item: { id: string }) => item.id)).toEqual([mine]);

    const otherWorkList = await get(listUrl(otherWorkId)).expect(200);
    expect(otherWorkList.body.data.total).toBe(1);

    const stranger = await createAuthorWithWork('stranger');
    await get(listUrl(), stranger.session.cookie).expect(404);
    await get(listUrl(otherWorkId), stranger.session.cookie).expect(404);
  });
});
