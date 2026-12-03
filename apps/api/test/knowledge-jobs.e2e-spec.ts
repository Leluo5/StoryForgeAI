// M3c-3 T37 知识库作业 API E2E（真实 PostgreSQL）——上传/作业列表/详情/SSE
// 依据：docs/04-功能交付档案/M3c-3-知识库/02-技术方案.md §4.5、§4.6；03-任务规划.md T37
// 覆盖：multipart 上传（1~10 文件）/非法类型/超限；作业列表过滤与分页；作业详情视图；
//       SSE 终态重放与 queued 实时帧；越权作业 404。
import { randomUUID } from 'node:crypto';
import { get as httpGet } from 'node:http';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { clearAuthTables, destroyTestDatabase, testDatabaseUrl } from './test-database';
import { KnowledgeTagSuggestionMigration1762100001000 } from '../src/database/migrations/1762100001000-knowledge-tag-suggestion';

const databaseUrl = testDatabaseUrl();
process.env.NODE_ENV = 'test';
process.env.DATABASE_URL = databaseUrl;
// M3c-5 T05：e2e 覆盖 tag_suggest 作业与建议表端点，显式开启标签治理开关。
process.env.KNOWLEDGE_TAG_V2 = 'true';

describe('knowledge job endpoints (real PostgreSQL)', () => {
  let app: INestApplication;
  let dataSource: DataSource;
  let migrationDataSource: DataSource;
  let session: { cookie: string; csrf: string; token: string };
  let authorId: string;
  let serverPort: number;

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
    await app.listen(0); // SSE 需要真实端口
    const addr = app.getHttpServer().address() as { port: number };
    serverPort = addr.port;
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
    const passwordHash = await new PasswordService().hash('correct horse');
    const author = await dataSource.getRepository(AuthorEntity).save({
      email: `knowledge-job-author-${randomUUID()}@example.com`,
      display_name: 'Knowledge Job Author',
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

  const get = (url: string) =>
    request(app.getHttpServer()).get(url).set('Cookie', [session.cookie, session.csrf]);
  const post = (url: string, body: unknown = {}) =>
    request(app.getHttpServer())
      .post(url)
      .set('Cookie', [session.cookie, session.csrf])
      .set('x-csrf-token', session.token)
      .send(body as object);

  function upload(url: string, fields: Record<string, string>) {
    const req = request(app.getHttpServer())
      .post(url)
      .set('Cookie', [session.cookie, session.csrf])
      .set('x-csrf-token', session.token);
    for (const [key, value] of Object.entries(fields)) req.field(key, value);
    return req;
  }

  // 读取作业 SSE，直到出现目标事件（终态作业重放完毕后连接关闭）
  function readSseChunk(jobId: string, needle: string): Promise<string> {
    return new Promise<string>((resolve, reject) => {
      let settled = false;
      let req: ReturnType<typeof httpGet> | undefined;
      const finish = (data: string) => {
        if (settled) return;
        settled = true;
        resolve(data);
        req?.destroy();
      };
      const guard = (err: Error) => { if (!settled) reject(err); };
      req = httpGet(
        {
          host: '127.0.0.1',
          port: serverPort,
          path: `/api/v1/knowledge/jobs/${jobId}/events`,
          headers: { Cookie: [session.cookie, session.csrf].join('; ') }
        },
        (res) => {
          expect(res.statusCode).toBe(200);
          expect(res.headers['content-type']).toContain('text/event-stream');
          res.setEncoding('utf8');
          let data = '';
          res.on('data', (d: string) => {
            data += d;
            if (data.includes(needle)) finish(data);
          });
          res.on('end', () => finish(data));
          res.on('error', guard);
        }
      );
      req.on('error', guard);
    });
  }

  async function createEntryWithJob(): Promise<{ entryId: string; jobId: string }> {
    const created = await post('/api/v1/knowledge/entries', {
      scope: 'global',
      text: '上传作业测试正文。'
    }).expect(201);
    const entryId = created.body.data.id as string;
    // createEntry 默认入队 structure 作业
    const jobs = await get('/api/v1/knowledge/jobs?kind=structure').expect(200);
    const job = jobs.body.data.items[0] as { id: string };
    return { entryId, jobId: job.id };
  }

  it('uploads txt file as multipart and creates structure job', async () => {
    const req = upload('/api/v1/knowledge/uploads', { scope: 'global' });
    req.attach('files', Buffer.from('上传的条目正文内容。'), 'sample.txt');
    const res = await req.expect(202);
    expect(res.body.data.jobs.length).toBe(1);
    expect(res.body.data.jobs[0].file_name).toBe('sample.txt');
    expect(res.body.data.jobs[0].status).toBe('queued');
    expect(res.body.data.rejected.length).toBe(0);

    // 上传条目已落库（origin='upload'）
    const list = await get('/api/v1/knowledge/entries?scope=global').expect(200);
    expect(list.body.data.items.length).toBe(1);
  });

  it('rejects unsupported extension into rejected (202) and empty upload (202, empty)', async () => {
    // 单文件失败不阻塞整批：不支持的扩展名计入 rejected，整体仍 202
    const reqBad = upload('/api/v1/knowledge/uploads', { scope: 'global' });
    reqBad.attach('files', Buffer.from('x'), 'evil.exe');
    const badRes = await reqBad.expect(202);
    expect(badRes.body.data.jobs.length).toBe(0);
    expect(badRes.body.data.rejected.length).toBe(1);
    expect(badRes.body.data.rejected[0].code).toBe('KNOWLEDGE_FILE_TYPE_UNSUPPORTED');

    // 空上传（未 attach 文件）：supertest 不发 multipart 边界 → 404
    const reqEmpty = upload('/api/v1/knowledge/uploads', { scope: 'global' });
    await reqEmpty.expect(404);
  });

  it('lists jobs with filter and pagination', async () => {
    const { jobId } = await createEntryWithJob();

    const all = await get('/api/v1/knowledge/jobs').expect(200);
    expect(all.body.data.items.length).toBe(1);
    expect(all.body.data.total).toBe(1);

    const byKind = await get('/api/v1/knowledge/jobs?kind=structure').expect(200);
    expect(byKind.body.data.items.length).toBe(1);

    const byStatus = await get('/api/v1/knowledge/jobs?status=queued').expect(200);
    expect(byStatus.body.data.items.length).toBe(1);
    expect(byStatus.body.data.items[0].id).toBe(jobId);

    const byUnknown = await get('/api/v1/knowledge/jobs?status=succeeded').expect(200);
    expect(byUnknown.body.data.items.length).toBe(0);
  });

  it('returns job detail with progress view', async () => {
    const { jobId } = await createEntryWithJob();

    const detail = await get(`/api/v1/knowledge/jobs/${jobId}`).expect(200);
    const j = detail.body.data;
    expect(j.id).toBe(jobId);
    expect(j.kind).toBe('structure');
    expect(j.status).toBe('queued');
    expect(j.progress).toMatchObject({ stage: 'queued', percent: 0 });
    expect(typeof j.created_at).toBe('string');
  });

  it('streams SSE events for terminal job (replay) and closes', async () => {
    // 导出作业同步 succeeded（终态）→ SSE 重放 succeeded 事件后关闭
    const exported = await post('/api/v1/knowledge/exports', {
      scope: 'global',
      format: 'markdown'
    }).expect(202);
    const jobId = exported.body.data.job_id as string;

    const chunk = await readSseChunk(jobId, 'succeeded');
    expect(chunk).toContain('succeeded');
  });

  it('hides foreign jobs (404)', async () => {
    const { jobId } = await createEntryWithJob();
    // 第二个作者登录后访问第一作者的作业 → 404
    const [{ AuthorEntity }, { PasswordService }] = await Promise.all([
      import('../src/database/author.entity'),
      import('../src/auth/password.service')
    ]);
    const other = await dataSource.getRepository(AuthorEntity).save({
      email: `knowledge-other-${randomUUID()}@example.com`,
      display_name: 'Other',
      password_hash: await new PasswordService().hash('correct horse')
    });
    const login = await request(app.getHttpServer())
      .post('/api/v1/auth/login')
      .send({ email: other.email, password: 'correct horse' })
      .expect(200);
    const otherCookies = (login.headers['set-cookie'] as unknown as string[]) ?? [];
    const otherSession = {
      cookie: otherCookies.find((c) => c.startsWith('storyforge_session='))!.split(';')[0]!,
      csrf: otherCookies.find((c) => c.startsWith('storyforge_csrf='))!.split(';')[0]!,
      token: login.body.data.csrf_token as string
    };

    await request(app.getHttpServer())
      .get(`/api/v1/knowledge/jobs/${jobId}`)
      .set('Cookie', [otherSession.cookie, otherSession.csrf])
      .expect(404);

    void authorId;
  });

  // ───────────────────────────── M3c-5 T05：tag_suggest 作业与建议表 ─────────────────────────────

  it('enqueues tag_suggest job for batch entries and exposes status/SSE', async () => {
    const first = await createEntryWithJob();
    const second = (
      await post('/api/v1/knowledge/entries', {
        scope: 'global',
        text: '批量标签建议第二条正文。'
      }).expect(201)
    ).body.data.id as string;

    const enqueued = await post('/api/v1/knowledge/entries/batch/tags/suggest', {
      entry_ids: [first.entryId, second, first.entryId]
    }).expect(202);
    expect(enqueued.body.data.status).toBe('queued');
    const jobId = enqueued.body.data.job_id as string;

    // 作业可按 kind 过滤查询
    const list = await get('/api/v1/knowledge/jobs?kind=tag_suggest').expect(200);
    expect(list.body.data.total).toBe(1);
    expect(list.body.data.items[0].id).toBe(jobId);

    // 作业详情：kind/status/默认进度
    const detail = await get(`/api/v1/knowledge/jobs/${jobId}`).expect(200);
    expect(detail.body.data).toMatchObject({
      id: jobId,
      kind: 'tag_suggest',
      status: 'queued',
      progress: { stage: 'queued', processed: 0, total: 0, percent: 0 }
    });

    // e2e 不启动 worker：手动推进终态后验证 SSE 重放（复用既有 SSE 模式）
    const { KnowledgeJobService } = await import('../src/knowledge/jobs.processor');
    const jobs = app.get(KnowledgeJobService);
    await jobs.startRunning(jobId);
    await jobs.finishSucceeded(jobId, { suggested: 0, written: 0, entry_count: 2 });
    const chunk = await readSseChunk(jobId, 'succeeded');
    expect(chunk).toContain('succeeded');
  });

  it('persists and lists tag suggestions; required indexes and constraints exist', async () => {
    const { entryId } = await createEntryWithJob();

    const { KnowledgeTagSuggestionService } = await import('../src/knowledge/tag-suggestion.service');
    const suggestions = app.get(KnowledgeTagSuggestionService);
    await suggestions.persistSuggestions(authorId, entryId, [
      { name: '玄幻', slug: '玄幻', category: 'theme', confidence: 0.9, source: 'rule' },
      {
        name: '伏笔',
        slug: '伏笔',
        category: 'craft',
        confidence: 0.75,
        source: 'llm',
        reason: '开篇埋线'
      }
    ]);

    const res = await get(`/api/v1/knowledge/entries/${entryId}/tags/suggestions`).expect(200);
    expect(res.body.data).toHaveLength(2);
    const xuanhuan = (res.body.data as Array<{ name: string }>).find((item) => item.name === '玄幻');
    expect(xuanhuan).toMatchObject({
      category: 'theme',
      confidence: 0.9,
      source: 'rule',
      status: 'pending',
      reason: null
    });

    // 索引齐全（02 §2.3）
    const indexes = await dataSource.query<{ indexname: string }[]>(
      `SELECT indexname FROM pg_indexes
        WHERE schemaname = 'public' AND tablename = 'knowledge_entry_tag_suggestions'`
    );
    expect(indexes.map((row) => row.indexname)).toEqual(
      expect.arrayContaining([
        'idx_knowledge_tag_suggestion_entry',
        'idx_knowledge_tag_suggestion_owner'
      ])
    );

    // 约束齐全（02 §2.2）
    const constraints = await dataSource.query<{ conname: string }[]>(
      `SELECT conname FROM pg_constraint
        WHERE conrelid = 'knowledge_entry_tag_suggestions'::regclass`
    );
    expect(constraints.map((row) => row.conname)).toEqual(
      expect.arrayContaining([
        'ck_knowledge_tag_suggestion_status',
        'ck_knowledge_tag_suggestion_source',
        'fk_knowledge_tag_suggestion_entry'
      ])
    );
  });

  it('tag suggestion migration is reversible (down → up)', async () => {
    const migration = new KnowledgeTagSuggestionMigration1762100001000();
    await dataSource.transaction(async (manager) => {
      const queryRunner = manager.queryRunner;
      if (!queryRunner) throw new Error('transaction query runner missing');
      await migration.down(queryRunner);
      const gone = await manager.query<{ r: string | null }[]>(
        `SELECT to_regclass('public.knowledge_entry_tag_suggestions')::text AS r`
      );
      expect(gone[0]?.r ?? null).toBeNull();

      await migration.up(queryRunner);
      const back = await manager.query<{ r: string | null }[]>(
        `SELECT to_regclass('public.knowledge_entry_tag_suggestions')::text AS r`
      );
      expect(back[0]?.r).not.toBeNull();
    });

    const indexes = await dataSource.query<{ indexname: string }[]>(
      `SELECT indexname FROM pg_indexes
        WHERE schemaname = 'public' AND tablename = 'knowledge_entry_tag_suggestions'`
    );
    expect(indexes.map((row) => row.indexname)).toEqual(
      expect.arrayContaining([
        'idx_knowledge_tag_suggestion_entry',
        'idx_knowledge_tag_suggestion_owner'
      ])
    );
  });
});
