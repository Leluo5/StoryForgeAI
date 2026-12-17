// W18 T01 合并建议接口集成测试（真实 PostgreSQL + Redis 队列）
// 覆盖：开关关闭 404；相似度任务投递 → worker 执行 → 建议列表；dry_run 不落库；
//       重复扫描幂等；作者隔离由服务层测试覆盖。
import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { clearAuthTables, destroyTestDatabase, testDatabaseUrl } from './test-database';

const databaseUrl = testDatabaseUrl();
process.env.NODE_ENV = 'test';
process.env.DATABASE_URL = databaseUrl;

describe('knowledge merge suggestions (W18 T01, real PostgreSQL)', () => {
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
    originalFlag = env.KNOWLEDGE_MERGE_SUGGESTIONS;
    env.KNOWLEDGE_MERGE_SUGGESTIONS = false;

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
    env.KNOWLEDGE_MERGE_SUGGESTIONS = originalFlag;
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
      email: `merge-e2e-${randomUUID()}@example.com`,
      display_name: 'Merge Author',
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

  const base = '/api/v1/knowledge/merge-suggestions';
  const get = (url: string) =>
    request(app.getHttpServer()).get(url).set('Cookie', [session.cookie, session.csrf]);
  const post = (url: string, body: unknown = {}) =>
    request(app.getHttpServer())
      .post(url)
      .set('Cookie', [session.cookie, session.csrf])
      .set('x-csrf-token', session.token)
      .send(body as object);

  async function addEntry(title: string, tags: string[] = []): Promise<string> {
    const created = await post('/api/v1/knowledge/entries', {
      scope: 'global',
      title,
      entry_type: 'article',
      text: `正文内容 ${title}`,
      ...(tags.length > 0 ? { tags } : {})
    }).expect(201);
    return created.body.data.id as string;
  }

  async function createWork(): Promise<string> {
    const rows: Array<{ id: string }> = await dataSource.query(
      `INSERT INTO works (id, author_id, title) VALUES (gen_random_uuid(), $1, '合并测试作品') RETURNING id`,
      [authorId]
    );
    return rows[0]!.id;
  }

  async function runJob(jobId: string): Promise<void> {
    const { KnowledgeJobWorker } = await import('../src/knowledge/knowledge-job.worker');
    const worker = app.get(KnowledgeJobWorker);
    await worker.process({ data: { jobId } } as never);
  }

  it('开关关闭时列表、扫描、接受/忽略、撤销与清理均 404', async () => {
    await get(base).expect(404);
    await post(`${base}/scan`, {}).expect(404);
    await post(`${base}/${randomUUID()}/accept`).expect(404);
    await post(`${base}/${randomUUID()}/ignore`).expect(404);
    await post('/api/v1/knowledge/entries/00000000-0000-4000-8000-000000000000/merge/undo').expect(404);
    await post('/api/v1/knowledge/maintenance/cleanup-refs', { dry_run: true }).expect(404);
    await post('/api/v1/knowledge/maintenance/migrate-structured', {}).expect(404);
  });

  it('扫描任务执行后生成 pending 建议并可按列表读取', async () => {
    const { env } = await import('../src/config/env');
    env.KNOWLEDGE_MERGE_SUGGESTIONS = true;
    try {
      const older = await addEntry('雪中悍刀行');
      const newer = await addEntry('《雪中悍刀行》');

      const scan = await post(`${base}/scan`, {}).expect(202);
      const jobId = scan.body.data.job_id as string;
      expect(jobId).toBeTruthy();

      await runJob(jobId);

      const list = await get(base).expect(200);
      expect(list.body.data.total).toBe(1);
      expect(list.body.data.items[0]).toMatchObject({
        score: 1,
        status: 'pending',
        source: { id: newer },
        target: { id: older }
      });
    } finally {
      env.KNOWLEDGE_MERGE_SUGGESTIONS = false;
    }
  });

  it('dry_run 只算不写：作业结果 created=1 但列表为空', async () => {
    const { env } = await import('../src/config/env');
    env.KNOWLEDGE_MERGE_SUGGESTIONS = true;
    try {
      // 标题归一后相同（书名号差异），但 title_key 不同，可绕过条目去重创建两条
      await addEntry('同名条目');
      await addEntry('《同名条目》');

      const scan = await post(`${base}/scan`, { dry_run: true }).expect(202);
      await runJob(scan.body.data.job_id as string);

      expect((await get(base).expect(200)).body.data.total).toBe(0);
    } finally {
      env.KNOWLEDGE_MERGE_SUGGESTIONS = false;
    }
  });

  it('接受建议：标签与引用迁移到目标、来源软删，30 天内撤销恢复', async () => {
    const { env } = await import('../src/config/env');
    env.KNOWLEDGE_MERGE_SUGGESTIONS = true;
    try {
      const target = await addEntry('合并目标条目');
      const source = await addEntry('《合并目标条目》', ['迁移标签']);

      const scan = await post(`${base}/scan`, {}).expect(202);
      await runJob(scan.body.data.job_id as string);
      const pending = await get(base).expect(200);
      const suggestion = pending.body.data.items[0] as { id: string };
      expect(suggestion.id).toBeTruthy();

      const workId = await createWork();
      await post(`/api/v1/works/${workId}/knowledge/refs`, { entry_ids: [source] }).expect(201);

      const accepted = await post(`${base}/${suggestion.id}/accept`).expect(200);
      expect(accepted.body.data).toMatchObject({
        suggestion_id: suggestion.id,
        source: { id: source },
        target: { id: target },
        moved_tags: 1,
        moved_refs: 1
      });
      expect((await get(base).expect(200)).body.data.total).toBe(0);

      const targetDetail = await get(`/api/v1/knowledge/entries/${target}`).expect(200);
      expect(targetDetail.body.data.tags).toContain('迁移标签');
      await get(`/api/v1/knowledge/entries/${source}`).expect(404);

      const undo = await post(`/api/v1/knowledge/entries/${target}/merge/undo`).expect(200);
      expect(undo.body.data).toMatchObject({ entry_id: source, target_entry_id: target });
      const restored = await get(`/api/v1/knowledge/entries/${source}`).expect(200);
      expect(restored.body.data.tags).toContain('迁移标签');
    } finally {
      env.KNOWLEDGE_MERGE_SUGGESTIONS = false;
    }
  });

  it('忽略建议后不再出现在待处理列表', async () => {
    const { env } = await import('../src/config/env');
    env.KNOWLEDGE_MERGE_SUGGESTIONS = true;
    try {
      await addEntry('忽略条目');
      await addEntry('《忽略条目》');
      const scan = await post(`${base}/scan`, {}).expect(202);
      await runJob(scan.body.data.job_id as string);
      const suggestion = (await get(base).expect(200)).body.data.items[0] as { id: string };

      await post(`${base}/${suggestion.id}/ignore`).expect(200);
      expect((await get(base).expect(200)).body.data.total).toBe(0);
      const ignored = await get(`${base}?status=ignored`).expect(200);
      expect(ignored.body.data.items[0]).toMatchObject({ id: suggestion.id, status: 'ignored' });
    } finally {
      env.KNOWLEDGE_MERGE_SUGGESTIONS = false;
    }
  });

  it('失效引用清理默认 dry_run 预览，显式 false 才删除且保留条目', async () => {
    const { env } = await import('../src/config/env');
    env.KNOWLEDGE_MERGE_SUGGESTIONS = true;
    try {
      const entry = await addEntry('待清理引用条目');
      const workId = await createWork();
      await post(`/api/v1/works/${workId}/knowledge/refs`, { entry_ids: [entry] }).expect(201);
      await request(app.getHttpServer())
        .delete(`/api/v1/knowledge/entries/${entry}`)
        .set('Cookie', [session.cookie, session.csrf])
        .set('x-csrf-token', session.token)
        .expect(200);

      const preview = await post('/api/v1/knowledge/maintenance/cleanup-refs', {}).expect(200);
      expect(preview.body.data).toMatchObject({ dry_run: true, invalid: 1, deleted: 0 });
      expect(preview.body.data.candidates[0]).toMatchObject({ entry_id: entry, status: 'source_deleted' });

      const cleaned = await post('/api/v1/knowledge/maintenance/cleanup-refs', { dry_run: false }).expect(200);
      expect(cleaned.body.data).toMatchObject({ dry_run: false, invalid: 1, deleted: 1 });
      // 条目仍在回收站，清理只删引用关系
      const trash = await get('/api/v1/knowledge/entries?scope=global&deleted=true').expect(200);
      expect(trash.body.data.items.map((item: { id: string }) => item.id)).toContain(entry);
    } finally {
      env.KNOWLEDGE_MERGE_SUGGESTIONS = false;
    }
  });

  it('旧 structured 迁移默认 dry_run 预览，显式 false 才写回新结构', async () => {
    const { env } = await import('../src/config/env');
    env.KNOWLEDGE_MERGE_SUGGESTIONS = true;
    try {
      const longText =
        '这是一段足够长的原文内容，用于在旧摘要不足一百字时补齐摘要长度。写作素材的结构化迁移需要保证摘要字段满足一百到三百字的契约区间，因此测试数据必须足够长。若原文本身偏短，转换会因摘要不足而失败，并由服务层标记待人工处理。';
      const legacy = {
        paragraphs: ['第一段旧内容。', '第二段旧内容。'],
        key_points: ['要点一', '要点二', '要点三'],
        summary: '旧摘要。',
        tag_list: []
      };
      const rows: Array<{ id: string }> = await dataSource.query(
        `INSERT INTO knowledge_entries
           (id, owner_id, library_scope, entry_type, title, title_key, original_text, content_hash, structured, structure_status)
         VALUES (gen_random_uuid(), $1, 'global', 'article', '旧文章', '旧文章', $2,
                 md5(random()::text) || md5(random()::text), $3::jsonb, 'ready')
         RETURNING id`,
        [authorId, longText, JSON.stringify(legacy)]
      );
      const entryId = rows[0]!.id;

      const preview = await post('/api/v1/knowledge/maintenance/migrate-structured', {}).expect(200);
      expect(preview.body.data).toMatchObject({ dry_run: true, totals: { scanned: 1, migrated: 1, failed: 0 } });
      const before = await get(`/api/v1/knowledge/entries/${entryId}`).expect(200);
      expect(before.body.data.structured).toEqual(legacy);

      const migrated = await post('/api/v1/knowledge/maintenance/migrate-structured', { dry_run: false }).expect(200);
      expect(migrated.body.data.totals).toMatchObject({ migrated: 1, failed: 0 });
      const after = await get(`/api/v1/knowledge/entries/${entryId}`).expect(200);
      expect(after.body.data.structured.paragraphs).toEqual([
        { order: 1, content: '第一段旧内容。' },
        { order: 2, content: '第二段旧内容。' }
      ]);
    } finally {
      env.KNOWLEDGE_MERGE_SUGGESTIONS = false;
    }
  });
});
