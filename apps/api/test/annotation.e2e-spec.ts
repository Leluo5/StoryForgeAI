// M-Ed-6 T03/T10 本章批注聚合端点（真实 PostgreSQL）
// 覆盖：路由可用、默认聚合评论、kinds 过滤、跨作品 404（不泄露存在性）、未登录 401；
//   T10 补：知识引用聚合 HTTP 用例、partial 适配器故障注入 HTTP 用例、灰度开关/白名单关闭行为。
import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { clearAuthTables, destroyTestDatabase, testDatabaseUrl } from './test-database';

const databaseUrl = testDatabaseUrl();
process.env.NODE_ENV = 'test';
process.env.DATABASE_URL = databaseUrl;

describe('chapter annotations endpoint (M-Ed-6 T03, real PostgreSQL)', () => {
  let app: INestApplication;
  let dataSource: DataSource;
  let migrationDataSource: DataSource;
  let session: { cookie: string; csrf: string; token: string };
  let authorId: string;
  let workId: string;
  let chapterId: string;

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

  async function bootstrap(): Promise<void> {
    const [{ AuthorEntity }, { PasswordService }] = await Promise.all([
      import('../src/database/author.entity'),
      import('../src/auth/password.service')
    ]);
    const author = await dataSource.getRepository(AuthorEntity).save({
      email: `annotation-${randomUUID()}@example.com`,
      display_name: 'Annotation Author',
      password_hash: await new PasswordService().hash('correct horse')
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

    const work = await request(app.getHttpServer())
      .post('/api/v1/works')
      .set('Cookie', [session.cookie, session.csrf])
      .set('x-csrf-token', session.token)
      .send({ title: '批注聚合作品', description: '' })
      .expect(201);
    workId = work.body.data.work.id as string;
    chapterId = work.body.data.first_chapter_id as string;

    await dataSource.query(
      `INSERT INTO comment_threads (id, chapter_id, anchor, content, author_id, status, anchor_status)
       VALUES ($1, $2, $3, '这里需要展开', $4, 'open', 'attached')`,
      [
        randomUUID(),
        chapterId,
        {
          start: 1,
          end: 5,
          original_text: '第一段',
          before_text: '',
          after_text: '',
          version: 0
        },
        authorId
      ]
    );
  }

  const get = (url: string, cookie = [session.cookie, session.csrf]) =>
    request(app.getHttpServer()).get(url).set('Cookie', cookie);

  async function insertKnowledgeEntry(): Promise<string> {
    const entryId = randomUUID();
    await dataSource.query(
      `INSERT INTO knowledge_entries
         (id, owner_id, library_scope, entry_type, type_source, title, title_key,
          original_text, content_hash, search_text, structure_status)
       VALUES ($1, $2, 'global', 'character', 'manual', '林远人物设定', '林远人物设定',
               '林远人物设定正文。', $3, '林远人物设定', 'ready')`,
      [entryId, authorId, randomUUID().replace(/-/g, '').padEnd(64, '0').slice(0, 64)]
    );
    return entryId;
  }

  async function insertCitation(input: {
    entryId: string;
    paragraphPid: string;
    detached: boolean;
    excerpt?: string;
  }): Promise<string> {
    const citationId = randomUUID();
    await dataSource.query(
      `INSERT INTO knowledge_text_citations
         (id, work_id, entry_id, entry_title_snapshot, entry_type_snapshot, chapter_id,
          paragraph_pid, range_start, range_end, excerpt, citation_type, detached_at, created_by)
       VALUES ($1, $2, $3, '林远人物设定', 'character', $4, $5, 0, 6, $6, 'reference', $7, $8)`,
      [
        citationId,
        workId,
        input.entryId,
        chapterId,
        input.paragraphPid,
        input.excerpt ?? '林远推门而入',
        input.detached ? new Date().toISOString() : null,
        authorId
      ]
    );
    return citationId;
  }

  it('GET 本章批注：默认返回评论，包含 chapter_version 与 partial/truncated', async () => {
    const res = await get(`/api/v1/works/${workId}/chapters/${chapterId}/annotations`).expect(200);
    expect(res.body.data.chapter_id).toBe(chapterId);
    expect(res.body.data.chapter_version).toBe(0);
    expect(res.body.data.partial).toBe(false);
    expect(res.body.data.truncated).toBe(false);
    expect(res.body.data.annotations).toHaveLength(1);
    expect(res.body.data.annotations[0]).toMatchObject({
      kind: 'comment',
      state: 'active',
      anchor: { type: 'range', offsetBase: 'doc', start: 1, end: 5, quote: '第一段' },
      source: { type: 'comment_thread', status: 'open' }
    });
  });

  it('kinds 过滤：请求未命中的类型返回空数组', async () => {
    const res = await get(
      `/api/v1/works/${workId}/chapters/${chapterId}/annotations?kinds=knowledge_citation`
    ).expect(200);
    expect(res.body.data.annotations).toEqual([]);
    expect(res.body.data.partial).toBe(false);
  });

  it('知识引用聚合：active 返回、detached 默认排除、显式 state=detached 返回（HTTP）', async () => {
    const entryId = await insertKnowledgeEntry();
    const pid = randomUUID();
    const activeId = await insertCitation({ entryId, paragraphPid: pid, detached: false });
    const detachedId = await insertCitation({
      entryId,
      paragraphPid: randomUUID(),
      detached: true
    });

    const res = await get(
      `/api/v1/works/${workId}/chapters/${chapterId}/annotations?kinds=knowledge_citation`
    ).expect(200);
    expect(res.body.data.annotations).toHaveLength(1);
    expect(res.body.data.annotations[0]).toMatchObject({
      id: activeId,
      kind: 'knowledge_citation',
      state: 'active',
      anchor: { type: 'paragraph', pid, excerpt: '林远推门而入' },
      source: {
        type: 'knowledge_entry',
        id: entryId,
        label: '林远人物设定',
        status: 'active',
        jump: { surface: 'knowledge', id: entryId }
      },
      stale: false,
      priority: 'P2',
      form: 'gutter'
    });

    const detachedRes = await get(
      `/api/v1/works/${workId}/chapters/${chapterId}/annotations?kinds=knowledge_citation&state=detached`
    ).expect(200);
    expect(detachedRes.body.data.annotations.map((item: { id: string }) => item.id)).toEqual([
      detachedId
    ]);
    expect(detachedRes.body.data.annotations[0].state).toBe('detached');
  });

  it('适配器故障：200 + partial + warnings，其他类型不受影响（HTTP 故障注入）', async () => {
    const [{ AppModule }, { configureApp }, { CharacterAnnotationAdapter }] = await Promise.all([
      import('../src/app.module'),
      import('../src/app.setup'),
      import('../src/annotation/character-annotation.adapter')
    ]);
    const faulty = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(CharacterAnnotationAdapter)
      .useValue({
        name: 'character',
        kinds: ['character_mark'] as const,
        load: async () => {
          throw new Error('injected adapter failure');
        }
      })
      .compile();
    const faultyApp = faulty.createNestApplication();
    configureApp(faultyApp);
    await faultyApp.init();
    try {
      const res = await request(faultyApp.getHttpServer())
        .get(
          `/api/v1/works/${workId}/chapters/${chapterId}/annotations?kinds=comment,character_mark`
        )
        .set('Cookie', [session.cookie, session.csrf])
        .expect(200);
      expect(res.body.data.partial).toBe(true);
      expect(res.body.data.warnings).toEqual(['character 适配器读取失败']);
      expect(res.body.data.annotations.map((item: { kind: string }) => item.kind)).toEqual([
        'comment'
      ]);
    } finally {
      await faultyApp.close();
    }
  });

  it('灰度关闭：白名单外 503、白名单作者/作品放行、数据保留（ANNOTATION_LAYER）', async () => {
    const { env } = await import('../src/config/env');
    const snapshot = {
      flag: env.ANNOTATION_LAYER,
      authors: [...env.ANNOTATION_LAYER_AUTHOR_WHITELIST],
      works: [...env.ANNOTATION_LAYER_WORK_WHITELIST]
    };
    const annotationsUrl = `/api/v1/works/${workId}/chapters/${chapterId}/annotations`;
    const citationsUrl = `/api/v1/works/${workId}/chapters/${chapterId}/knowledge-citations`;
    try {
      env.ANNOTATION_LAYER = false;
      env.ANNOTATION_LAYER_AUTHOR_WHITELIST = [];
      env.ANNOTATION_LAYER_WORK_WHITELIST = [];

      const blocked = await get(annotationsUrl).expect(503);
      expect(blocked.body.error.details.code).toBe('ANNOTATION_LAYER_DISABLED');

      // 关闭只停用入口，数据保留
      const rows = await dataSource.query(
        `SELECT count(*)::int AS count FROM comment_threads WHERE chapter_id = $1`,
        [chapterId]
      );
      expect(rows[0].count).toBe(1);

      // 白名单作者放行
      env.ANNOTATION_LAYER_AUTHOR_WHITELIST = [authorId];
      const authorAllowed = await get(annotationsUrl).expect(200);
      expect(authorAllowed.body.data.annotations).toHaveLength(1);

      // 白名单作品放行（清空作者白名单）
      env.ANNOTATION_LAYER_AUTHOR_WHITELIST = [];
      env.ANNOTATION_LAYER_WORK_WHITELIST = [workId];
      await get(annotationsUrl).expect(200);

      // 写入口同一口径：引用写入同样 503
      env.ANNOTATION_LAYER_WORK_WHITELIST = [];
      const writeBlocked = await request(app.getHttpServer())
        .post(citationsUrl)
        .set('Cookie', [session.cookie, session.csrf])
        .set('x-csrf-token', session.token)
        .send({ entry_id: randomUUID(), paragraph_pid: randomUUID() })
        .expect(503);
      expect(writeBlocked.body.error.details.code).toBe('ANNOTATION_LAYER_DISABLED');
    } finally {
      env.ANNOTATION_LAYER = snapshot.flag;
      env.ANNOTATION_LAYER_AUTHOR_WHITELIST = snapshot.authors;
      env.ANNOTATION_LAYER_WORK_WHITELIST = snapshot.works;
    }
  });

  it('跨作者 404 且不泄露存在性；未登录 401', async () => {
    const [{ AuthorEntity }, { PasswordService }] = await Promise.all([
      import('../src/database/author.entity'),
      import('../src/auth/password.service')
    ]);
    const other = await dataSource.getRepository(AuthorEntity).save({
      email: `annotation-other-${randomUUID()}@example.com`,
      display_name: 'Other',
      password_hash: await new PasswordService().hash('correct horse')
    });
    const login = await request(app.getHttpServer())
      .post('/api/v1/auth/login')
      .send({ email: other.email, password: 'correct horse' })
      .expect(200);
    const cookies = (login.headers['set-cookie'] as unknown as string[]) ?? [];
    const otherCookie = cookies.find((c) => c.startsWith('storyforge_session='))!.split(';')[0]!;
    const otherCsrf = cookies.find((c) => c.startsWith('storyforge_csrf='))!.split(';')[0]!;

    const res = await get(`/api/v1/works/${workId}/chapters/${chapterId}/annotations`, [
      otherCookie,
      otherCsrf
    ]).expect(404);
    expect(res.body.error.details.code).toBe('ANNOTATION_CHAPTER_NOT_FOUND');
    await request(app.getHttpServer())
      .get(`/api/v1/works/${workId}/chapters/${chapterId}/annotations`)
      .expect(401);
  });
});
