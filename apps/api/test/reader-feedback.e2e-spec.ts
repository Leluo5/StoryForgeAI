import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { clearAuthTables, destroyTestDatabase, testDatabaseUrl } from './test-database';

const databaseUrl = testDatabaseUrl();
process.env.NODE_ENV = 'test';
process.env.DATABASE_URL = databaseUrl;

// M3c-6 T22 读者反馈接口集成测试（真实 PostgreSQL）
// 真源：01-产品与设计/读者反馈闭环设计.md §5.2 / §10（RF-01–RF-16）、03-任务规划 T22/T24。
// 覆盖：开关关闭五端点 404；未登录 401 / 缺 CSRF 403；RF-01–RF-16 端点层；
// 跨作者 / 跨作品 404、路由顺序 summary 不被 :linkId 吞掉、500 条上限、结束章删除置 truncated。
// 汇总纯规则（加权、最新覆盖、R-01–R-03）已由 src/plot/reader-feedback-summary.test.ts 覆盖。

describe('reader feedback endpoints (M3c-6 T22, real PostgreSQL)', () => {
  let app: INestApplication;
  let dataSource: DataSource;
  let migrationDataSource: DataSource;
  let session: { cookie: string; csrf: string; token: string };
  let authorId: string;
  let workId: string;
  let chapterIds: string[];
  let originalFlag: boolean;

  beforeAll(async () => {
    const [{ AppModule }, { configureApp }, { createDataSource }, { env }] = await Promise.all([
      import('../src/app.module'),
      import('../src/app.setup'),
      import('../src/database/data-source'),
      import('../src/config/env')
    ]);
    originalFlag = env.PLOT_READER_FEEDBACK;
    env.PLOT_READER_FEEDBACK = true;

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
    env.PLOT_READER_FEEDBACK = true;
    await clearAuthTables(dataSource);
    await bootstrap();
  });

  afterAll(async () => {
    const { env } = await import('../src/config/env');
    env.PLOT_READER_FEEDBACK = originalFlag;
    await app.close();
    await destroyTestDatabase(migrationDataSource);
  });

  async function bootstrap(): Promise<void> {
    const [{ AuthorEntity }, { PasswordService }, { WorkService }] = await Promise.all([
      import('../src/database/author.entity'),
      import('../src/auth/password.service'),
      import('../src/writing/work.service')
    ]);
    const passwordHash = await new PasswordService().hash('correct horse');
    const author = await dataSource.getRepository(AuthorEntity).save({
      email: `reader-feedback-${randomUUID()}@example.com`,
      display_name: 'Reader Author',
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

    const created = await new WorkService(dataSource).create(authorId, {
      title: '读者反馈作品',
      description: ''
    });
    workId = created.work.id;
    chapterIds = [created.first_chapter_id];
  }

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
  const del = (url: string) =>
    request(app.getHttpServer())
      .delete(url)
      .set('Cookie', [session.cookie, session.csrf])
      .set('x-csrf-token', session.token);

  const baseUrl = () => `/api/v1/works/${workId}/reader-signals`;
  const summaryUrl = () => `${baseUrl()}/summary`;
  const linkUrl = (linkId: string) => `${baseUrl()}/${linkId}`;

  /** 追加有正文章节，返回章节 id（按章序升序） */
  async function addChapters(count: number, options: { content?: boolean; volumePosition?: number } = {}): Promise<string[]> {
    const [{ VolumeEntity }, { ChapterEntity }] = await Promise.all([
      import('../src/database/volume.entity'),
      import('../src/database/chapter.entity')
    ]);
    const volume = await dataSource.getRepository(VolumeEntity).save(
      dataSource.getRepository(VolumeEntity).create({
        id: randomUUID(),
        work_id: workId,
        title: `反馈卷 ${options.volumePosition ?? 10}`,
        position: options.volumePosition ?? 10
      })
    );
    const ids: string[] = [];
    for (let index = 0; index < count; index += 1) {
      const document = options.content
        ? {
            type: 'doc',
            content: [
              {
                type: 'paragraph',
                content: [{ type: 'text', text: `第 ${index + 1} 章正文` }]
              }
            ]
          }
        : { type: 'doc', content: [{ type: 'paragraph' }] };
      const chapter = await dataSource.getRepository(ChapterEntity).save(
        dataSource.getRepository(ChapterEntity).create({
          id: randomUUID(),
          work_id: workId,
          volume_id: volume.id,
          title: `章 ${index + 1}`,
          position: index,
          document: document as never,
          version: 0,
          content_hash: 'x'
        })
      );
      ids.push(chapter.id);
    }
    chapterIds.push(...ids);
    return ids;
  }

  async function createEntry(
    options: { type?: string; scope?: 'global' | 'work'; ownerId?: string; workId?: string } = {}
  ): Promise<string> {
    const { KnowledgeEntryEntity } = await import('../src/database/knowledge-entry.entity');
    const repository = dataSource.getRepository(KnowledgeEntryEntity);
    const id = randomUUID();
    const title = `反馈-${id}`;
    const entry = await repository.save(
      repository.create({
        id,
        owner_id: options.ownerId ?? authorId,
        library_scope: options.scope ?? 'global',
        work_id: options.scope === 'work' ? options.workId ?? workId : null,
        entry_type: options.type ?? 'reader_feedback',
        type_source: 'manual',
        title,
        title_key: title,
        original_text: '第 3 章追读下滑 12%',
        // 全局库按 (owner_id, content_hash) 唯一，逐条生成不同哈希
        content_hash: id.replace(/-/g, '').padEnd(64, '0'),
        structure_status: 'ready'
      })
    );
    return entry.id;
  }

  async function createLink(body: Record<string, unknown>): Promise<string> {
    const response = await post(baseUrl(), body).expect(201);
    return response.body.data.link.id as string;
  }

  it('开关关闭：五端点全部 404 PLOT_READER_FEEDBACK_DISABLED，章节读取不受影响', async () => {
    const { env } = await import('../src/config/env');
    env.PLOT_READER_FEEDBACK = false;
    try {
      const read = await get(baseUrl()).expect(404);
      expect(read.body.error.code).toBe('NOT_FOUND');
      expect(read.body.error.details.code).toBe('PLOT_READER_FEEDBACK_DISABLED');
      await get(summaryUrl()).expect(404);
      await post(baseUrl(), {
        entry_id: randomUUID(),
        start_chapter_id: chapterIds[0]!,
        signal_kind: 'drop_rate',
        metric_value: 10
      }).expect(404);
      await patch(linkUrl(randomUUID()), { note: 'x' }).expect(404);
      await del(linkUrl(randomUUID())).expect(404);

      const chapter = await get(`/api/v1/works/${workId}/chapters/${chapterIds[0]!}`).expect(200);
      expect(chapter.body.data).toMatchObject({ id: chapterIds[0] });
    } finally {
      env.PLOT_READER_FEEDBACK = true;
    }
  });

  it('未登录读取 401，写入缺 CSRF 403', async () => {
    await request(app.getHttpServer()).get(summaryUrl()).expect(401);
    await request(app.getHttpServer())
      .post(baseUrl())
      .set('Cookie', [session.cookie, session.csrf])
      .send({ entry_id: randomUUID(), start_chapter_id: chapterIds[0]!, signal_kind: 'note' })
      .expect(403);
  });

  it('RF-02 条目约束：非 reader_feedback 422，跨作者 / 跨作品条目 404', async () => {
    const entryId = await createEntry();
    const characterEntry = await createEntry({ type: 'character' });
    const wrongType = await post(baseUrl(), {
      entry_id: characterEntry,
      start_chapter_id: chapterIds[0]!,
      signal_kind: 'drop_rate',
      metric_value: 10
    }).expect(422);
    expect(wrongType.body.error.details.code).toBe('READER_FEEDBACK_ENTRY_TYPE');

    const { AuthorEntity } = await import('../src/database/author.entity');
    const stranger = await dataSource.getRepository(AuthorEntity).save({
      email: `stranger-${randomUUID()}@example.com`,
      display_name: 'Stranger',
      password_hash: 'x'
    });
    const foreignEntry = await createEntry({ ownerId: stranger.id });
    const crossAuthor = await post(baseUrl(), {
      entry_id: foreignEntry,
      start_chapter_id: chapterIds[0]!,
      signal_kind: 'drop_rate',
      metric_value: 10
    }).expect(404);
    expect(crossAuthor.body.error.code).toBe('NOT_FOUND');

    const { WorkService } = await import('../src/writing/work.service');
    const otherWork = await new WorkService(dataSource).create(authorId, { title: '别的作品', description: '' });
    const otherWorkEntry = await createEntry({ scope: 'work', workId: otherWork.work.id });
    await post(baseUrl(), {
      entry_id: otherWorkEntry,
      start_chapter_id: chapterIds[0]!,
      signal_kind: 'drop_rate',
      metric_value: 10
    }).expect(404);
    await post(baseUrl(), {
      entry_id: entryId,
      start_chapter_id: otherWork.first_chapter_id,
      signal_kind: 'drop_rate',
      metric_value: 10
    }).expect(404);
  });

  it('请求契约：取值越界、note 带值、非 note 缺值、样本量非正、未知字段均 422', async () => {
    const entryId = await createEntry();
    const start = chapterIds[0]!;
    const invalid: Array<Record<string, unknown>> = [
      { entry_id: entryId, start_chapter_id: start, signal_kind: 'drop_rate', metric_value: 120 },
      { entry_id: entryId, start_chapter_id: start, signal_kind: 'sentiment', metric_value: -120 },
      { entry_id: entryId, start_chapter_id: start, signal_kind: 'note', metric_value: 1 },
      { entry_id: entryId, start_chapter_id: start, signal_kind: 'retention' },
      { entry_id: entryId, start_chapter_id: start, signal_kind: 'sentiment', metric_value: -10, sample_size: 0 },
      { entry_id: entryId, start_chapter_id: start, signal_kind: 'drop_rate', metric_value: 10, slot: 1 }
    ];
    for (const body of invalid) {
      const response = await post(baseUrl(), body).expect(422);
      expect(response.body.error.code).toBe('VALIDATION_ERROR');
    }
    // note 无数值、sentiment 带样本量合法
    await createLink({ entry_id: entryId, start_chapter_id: start, signal_kind: 'note', note: '纯备注' });
    await createLink({
      entry_id: entryId,
      start_chapter_id: start,
      signal_kind: 'sentiment',
      metric_value: -50.5,
      sample_size: 10
    });
  });

  it('RF-03 区间非法：起始章晚于结束章 400，结束章不存在 404', async () => {
    const extra = await addChapters(2);
    const entryId = await createEntry();
    const reversed = await post(baseUrl(), {
      entry_id: entryId,
      start_chapter_id: extra[1]!,
      end_chapter_id: extra[0]!,
      signal_kind: 'drop_rate',
      metric_value: 10
    }).expect(400);
    expect(reversed.body.error.details.code).toBe('READER_FEEDBACK_RANGE_INVALID');
    await post(baseUrl(), {
      entry_id: entryId,
      start_chapter_id: extra[0]!,
      end_chapter_id: randomUUID(),
      signal_kind: 'drop_rate',
      metric_value: 10
    }).expect(404);
  });

  it('RF-07 区间超过 200 章 400，恰好 200 章可写入', async () => {
    const chapters = await addChapters(201, { volumePosition: 20 });
    const entryId = await createEntry();
    const tooLarge = await post(baseUrl(), {
      entry_id: entryId,
      start_chapter_id: chapters[0]!,
      end_chapter_id: chapters[200]!,
      signal_kind: 'drop_rate',
      metric_value: 10
    }).expect(400);
    expect(tooLarge.body.error.details.code).toBe('READER_FEEDBACK_RANGE_TOO_LARGE');

    await createLink({
      entry_id: entryId,
      start_chapter_id: chapters[1]!,
      end_chapter_id: chapters[200]!,
      signal_kind: 'drop_rate',
      metric_value: 10
    });
  });

  it('RF-01 / RF-05 / RF-06 / RF-10 / RF-15 / RF-16 汇总与洞察可用', async () => {
    const extra = await addChapters(5);
    const entryId = await createEntry();
    const forSummary = await createEntry();
    const [c1, c2, c3, c4, c5] = extra as [string, string, string, string, string];

    // 区间 3–5 下滑 12
    await createLink({
      entry_id: entryId,
      start_chapter_id: c3,
      end_chapter_id: c5,
      signal_kind: 'drop_rate',
      metric_value: 12
    });
    // RF-06：同章第二条下滑（更新更晚）覆盖为 30
    await createLink({
      entry_id: forSummary,
      start_chapter_id: c4,
      signal_kind: 'drop_rate',
      metric_value: 30
    });
    // RF-15：情绪 -50（无样本）与 -10（样本 3）加权为 -20
    await createLink({ entry_id: entryId, start_chapter_id: c2, signal_kind: 'sentiment', metric_value: -50 });
    await createLink({
      entry_id: forSummary,
      start_chapter_id: c2,
      signal_kind: 'sentiment',
      metric_value: -10,
      sample_size: 3
    });

    // RF-16：summary 命中静态路由，不被 :linkId 吞掉
    const summary = await get(summaryUrl()).expect(200);
    const chapters = summary.body.data.chapters as Array<{
      chapter_id: string;
      drop_rate: number | null;
      sentiment: number | null;
      feedback_count: number;
      entry_ids: string[];
    }>;
    expect(chapters).toHaveLength(6);
    expect(chapters[3]).toMatchObject({ chapter_id: c3, drop_rate: 12, feedback_count: 1 });
    expect(chapters[4]).toMatchObject({ chapter_id: c4, drop_rate: 30, feedback_count: 2 });
    expect(chapters[5]).toMatchObject({ chapter_id: c5, drop_rate: 12, feedback_count: 1 });
    expect(chapters[2]).toMatchObject({ chapter_id: c2, sentiment: -20, feedback_count: 2 });
    expect(chapters[2]!.entry_ids.sort()).toEqual([entryId, forSummary].sort());
    // R-01：下滑最大值在 c4
    expect(summary.body.data.insights.top_drop_chapter).toEqual({ chapter_id: c4, value: 30 });
    expect(summary.body.data.insights.negative_runs).toEqual([]);

    // 区间筛选只返回指定章节，信号筛选只统计该信号
    const scoped = await get(`${summaryUrl()}?from_chapter_id=${c3}&to_chapter_id=${c4}`).expect(200);
    expect((scoped.body.data.chapters as Array<{ chapter_id: string }>).map((item) => item.chapter_id)).toEqual([c3, c4]);
    const sentimentOnly = await get(`${summaryUrl()}?signal_kind=sentiment`).expect(200);
    const c4Sentiment = (sentimentOnly.body.data.chapters as Array<{ chapter_id: string; drop_rate: number | null }>).find(
      (item) => item.chapter_id === c4
    );
    expect(c4Sentiment?.drop_rate).toBeNull();

    // 列表与过滤
    const all = await get(baseUrl()).expect(200);
    expect(all.body.data.links).toHaveLength(4);
    const bySignal = await get(`${baseUrl()}?signal_kind=sentiment`).expect(200);
    expect(bySignal.body.data.links).toHaveLength(2);
    const byEntry = await get(`${baseUrl()}?entry_id=${forSummary}`).expect(200);
    expect(byEntry.body.data.links).toHaveLength(2);
  });

  it('RF-10 / RF-14 负向洞察：连续 3 章上报，中间缺数据中断', async () => {
    const extra = await addChapters(5);
    const entryId = await createEntry();
    const [c1, c2, c3, , c5] = extra as [string, string, string, string, string];

    await createLink({ entry_id: entryId, start_chapter_id: c1, signal_kind: 'sentiment', metric_value: -40 });
    await createLink({ entry_id: entryId, start_chapter_id: c2, signal_kind: 'sentiment', metric_value: -40 });
    let summary = await get(summaryUrl()).expect(200);
    expect(summary.body.data.insights.negative_runs).toEqual([]);

    await createLink({ entry_id: entryId, start_chapter_id: c3, signal_kind: 'sentiment', metric_value: -40 });
    summary = await get(summaryUrl()).expect(200);
    expect(summary.body.data.insights.negative_runs).toEqual([
      { start_chapter_id: c1, end_chapter_id: c3, length: 3 }
    ]);

    // c4 无数据 → 中断；c5 单独负向不构成新连续段
    await createLink({ entry_id: entryId, start_chapter_id: c5, signal_kind: 'sentiment', metric_value: -40 });
    summary = await get(summaryUrl()).expect(200);
    expect(summary.body.data.insights.negative_runs).toEqual([
      { start_chapter_id: c1, end_chapter_id: c3, length: 3 }
    ]);
  });

  it('R-03 无数据章节：有正文未关联的章节进入 missing_chapters', async () => {
    const withContent = await addChapters(2, { content: true });
    const entryId = await createEntry();
    await createLink({ entry_id: entryId, start_chapter_id: withContent[0]!, signal_kind: 'drop_rate', metric_value: 5 });
    const summary = await get(summaryUrl()).expect(200);
    expect(summary.body.data.insights.missing_chapters).toEqual([withContent[1]]);
  });

  it('RF-08 删除知识库条目后关联级联删除', async () => {
    const entryId = await createEntry();
    await createLink({ entry_id: entryId, start_chapter_id: chapterIds[0]!, signal_kind: 'drop_rate', metric_value: 10 });
    const before = await get(baseUrl()).expect(200);
    expect(before.body.data.links).toHaveLength(1);

    await dataSource.query('DELETE FROM knowledge_entries WHERE id = $1', [entryId]);
    const after = await get(baseUrl()).expect(200);
    expect(after.body.data.links).toEqual([]);
  });

  it('RF-09 / RF-13 删除结束章置 truncated 并跳过汇总，重新确认后恢复', async () => {
    const extra = await addChapters(3);
    const entryId = await createEntry();
    const [c1, c2, c3] = extra as [string, string, string];
    const linkId = await createLink({
      entry_id: entryId,
      start_chapter_id: c1,
      end_chapter_id: c3,
      signal_kind: 'drop_rate',
      metric_value: 20
    });

    await dataSource.query('DELETE FROM chapters WHERE id = $1', [c3]);
    const listed = await get(baseUrl()).expect(200);
    expect(listed.body.data.links[0]).toMatchObject({
      id: linkId,
      end_chapter_id: null,
      truncated: true
    });
    let summary = await get(summaryUrl()).expect(200);
    const c1Summary = (summary.body.data.chapters as Array<{ chapter_id: string; feedback_count: number }>).find(
      (item) => item.chapter_id === c1
    );
    expect(c1Summary?.feedback_count).toBe(0);

    const confirmed = await patch(linkUrl(linkId), { end_chapter_id: c2 }).expect(200);
    expect(confirmed.body.data.link).toMatchObject({ truncated: false, end_chapter_id: c2, start_chapter_id: c1 });
    summary = await get(summaryUrl()).expect(200);
    const restored = (summary.body.data.chapters as Array<{ chapter_id: string; feedback_count: number }>).find(
      (item) => item.chapter_id === c2
    );
    expect(restored?.feedback_count).toBe(1);
  });

  it('RF-11 重复区间与信号 409，且不写入', async () => {
    const entryId = await createEntry();
    const body = {
      entry_id: entryId,
      start_chapter_id: chapterIds[0]!,
      signal_kind: 'drop_rate',
      metric_value: 10
    };
    await createLink(body);
    const duplicate = await post(baseUrl(), body).expect(409);
    expect(duplicate.body.error.details.code).toBe('READER_FEEDBACK_LINK_DUPLICATE');
    const listed = await get(baseUrl()).expect(200);
    expect(listed.body.data.links).toHaveLength(1);
  });

  it('RF-12 单作品第 501 条关联 409 READER_FEEDBACK_LINK_LIMIT', async () => {
    await dataSource.query(
      `INSERT INTO knowledge_entries
         (id, owner_id, library_scope, entry_type, title, title_key, original_text, content_hash)
       SELECT gen_random_uuid(), $1, 'global', 'reader_feedback', 'limit-' || i, 'limit-key-' || i, 'x',
              md5(i::text) || md5((i + 1000)::text)
       FROM generate_series(1, 500) AS i`,
      [authorId]
    );
    await dataSource.query(
      `INSERT INTO reader_feedback_links (id, work_id, entry_id, start_chapter_id, signal_kind, created_by)
       SELECT gen_random_uuid(), $1, entry.id, $2, 'note', $3
       FROM knowledge_entries entry
       WHERE entry.owner_id = $4 AND entry.title LIKE 'limit-%'`,
      [workId, chapterIds[0]!, authorId, authorId]
    );

    const entryId = await createEntry();
    const overflow = await post(baseUrl(), {
      entry_id: entryId,
      start_chapter_id: chapterIds[0]!,
      signal_kind: 'drop_rate',
      metric_value: 10
    }).expect(409);
    expect(overflow.body.error.details.code).toBe('READER_FEEDBACK_LINK_LIMIT');
  });

  it('修改与删除：越权作品 404、不存在的关联 404、删除不删知识库条目', async () => {
    const entryId = await createEntry();
    const linkId = await createLink({
      entry_id: entryId,
      start_chapter_id: chapterIds[0]!,
      signal_kind: 'drop_rate',
      metric_value: 10
    });

    await patch(linkUrl(randomUUID()), { note: 'x' }).expect(404);
    await del(linkUrl(randomUUID())).expect(404);

    const updated = await patch(linkUrl(linkId), { metric_value: 25, note: '复盘后修正' }).expect(200);
    expect(updated.body.data.link).toMatchObject({ metric_value: 25, note: '复盘后修正' });

    const removed = await del(linkUrl(linkId)).expect(200);
    expect(removed.body.data).toEqual({ deleted: true });
    const entries = await dataSource.query('SELECT id FROM knowledge_entries WHERE id = $1', [entryId]);
    expect(entries).toHaveLength(1);
  });
});
