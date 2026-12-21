// D-6 作者级信任自动标 E2E（真实 PostgreSQL + Redis）
// 覆盖：设置读写与默认值（off）、CSRF/未登录、作者隔离与越权 404、
//      开启后 kb.auto_tag 自动 apply（merge_empty_only）+ 审计（作者/job/应用条数）、幂等回放、
//      关闭时保持人工 apply、不扩散到 kb.link_suggest。
import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { knowledgeAutoApplyMetaSchema, knowledgeSettingsSchema } from '@storyforge/contracts';
import {
  clearAuthTables,
  destroyTestDatabase,
  testDatabaseUrl
} from './test-database';
import type { KnowledgeJobWorker } from '../src/knowledge/knowledge-job.worker';

const databaseUrl = testDatabaseUrl();
process.env.NODE_ENV = 'test';
process.env.DATABASE_URL = databaseUrl;

interface Session {
  cookie: string;
  csrf: string;
  token: string;
  id: string;
}

describe('D-6 信任自动标：作者级设置与 kb.auto_tag 自动 apply', () => {
  let app: INestApplication;
  let dataSource: DataSource;
  let migrationDataSource: DataSource;
  let worker: KnowledgeJobWorker;
  let session: Session;

  beforeAll(async () => {
    const [{ AppModule }, { configureApp }, { createDataSource }, { KnowledgeJobWorker: WorkerClass }] =
      await Promise.all([
        import('../src/app.module'),
        import('../src/app.setup'),
        import('../src/database/data-source'),
        import('../src/knowledge/knowledge-job.worker')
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
    worker = module.get(WorkerClass);
  });

  beforeEach(async () => {
    await clearAuthTables(dataSource);
    session = await login(`d6-${randomUUID()}@example.com`, 'D6 Author');
  });

  afterAll(async () => {
    await app.close();
    await destroyTestDatabase(migrationDataSource);
  });

  async function login(email: string, displayName: string): Promise<Session> {
    const [{ AuthorEntity }, { PasswordService }] = await Promise.all([
      import('../src/database/author.entity'),
      import('../src/auth/password.service')
    ]);
    const passwordHash = await new PasswordService().hash('correct horse');
    const author = await dataSource.getRepository(AuthorEntity).save({
      email,
      display_name: displayName,
      password_hash: passwordHash
    });
    const loginResponse = await request(app.getHttpServer())
      .post('/api/v1/auth/login')
      .send({ email, password: 'correct horse' })
      .expect(200);
    const cookies = (loginResponse.headers['set-cookie'] as unknown as string[]) ?? [];
    return {
      cookie: cookies.find((c) => c.startsWith('storyforge_session='))!.split(';')[0]!,
      csrf: cookies.find((c) => c.startsWith('storyforge_csrf='))!.split(';')[0]!,
      token: loginResponse.body.data.csrf_token as string,
      id: author.id
    };
  }

  const get = (url: string, withSession: Session = session) =>
    request(app.getHttpServer()).get(url).set('Cookie', [withSession.cookie, withSession.csrf]);

  const put = (url: string, body: unknown, withSession: Session = session) =>
    request(app.getHttpServer())
      .put(url)
      .set('Cookie', [withSession.cookie, withSession.csrf])
      .set('x-csrf-token', withSession.token)
      .send(body as object);

  const post = (url: string, body: unknown = {}, withSession: Session = session) =>
    request(app.getHttpServer())
      .post(url)
      .set('Cookie', [withSession.cookie, withSession.csrf])
      .set('x-csrf-token', withSession.token)
      .send(body as object);

  async function insertEntry(opts: { ownerId?: string; title?: string; text?: string } = {}): Promise<string> {
    const id = randomUUID();
    const title = opts.title ?? `条目-${id.slice(0, 8)}`;
    await dataSource.query(
      `INSERT INTO knowledge_entries
         (id, owner_id, library_scope, work_id, entry_type, title, title_key, original_text, content_hash, search_text)
       VALUES ($1, $2, 'global', NULL, 'setting', $3, $3, $4, $5, $4)`,
      [
        id,
        opts.ownerId ?? session.id,
        title,
        opts.text ?? `${title} 的正文：星际战争与伏笔交织，星海帝国以量子航道立国。`,
        randomUUID().replace(/-/g, '').padEnd(64, '0').slice(0, 64)
      ]
    );
    return id;
  }

  async function runWorker(jobId: string): Promise<void> {
    await worker.process({ data: { jobId }, attemptsMade: 0 } as never);
  }

  async function entryTagCount(entryId: string): Promise<number> {
    const rows = await dataSource.query<{ count: string }[]>(
      'SELECT COUNT(*)::text AS count FROM knowledge_entry_tags WHERE entry_id = $1',
      [entryId]
    );
    return Number(rows[0]!.count);
  }

  const settingsUrl = '/api/v1/knowledge/settings';
  const jobsUrl = '/api/v1/knowledge/jobs';

  it('设置读写：默认 off，写 on 后可读回，写回 off 生效，且写审计', async () => {
    const initial = await get(settingsUrl).expect(200);
    expect(knowledgeSettingsSchema.safeParse(initial.body.data).success).toBe(true);
    expect(initial.body.data).toEqual({ trust_auto_tag: false });

    const enabled = await put(settingsUrl, { trust_auto_tag: true }).expect(200);
    expect(enabled.body.data).toEqual({ trust_auto_tag: true });
    expect((await get(settingsUrl).expect(200)).body.data).toEqual({ trust_auto_tag: true });

    const disabled = await put(settingsUrl, { trust_auto_tag: false }).expect(200);
    expect(disabled.body.data).toEqual({ trust_auto_tag: false });

    const audits = await dataSource.query<{ detail: Record<string, unknown> }[]>(
      "SELECT detail FROM audit_logs WHERE action = 'knowledge_settings_update' AND actor_id = $1 ORDER BY created_at",
      [session.id]
    );
    expect(audits.map((row) => row.detail)).toEqual([
      { key: 'settings.knowledge.trust_auto_tag', old: false, new: true },
      { key: 'settings.knowledge.trust_auto_tag', old: true, new: false }
    ]);
  });

  it('鉴权：未登录 401，缺少 CSRF 403，参数非法 422', async () => {
    await request(app.getHttpServer()).get(settingsUrl).expect(401);
    await request(app.getHttpServer())
      .put(settingsUrl)
      .set('Cookie', [session.cookie, session.csrf])
      .send({ trust_auto_tag: true })
      .expect(403);
    await put(settingsUrl, { trust_auto_tag: 'yes' }).expect(422);
  });

  it('作者隔离：他人读到自己的默认值，不能消费我的作业（404）', async () => {
    await put(settingsUrl, { trust_auto_tag: true }).expect(200);
    const other = await login(`d6-other-${randomUUID()}@example.com`, 'D6 Other');

    expect((await get(settingsUrl, other).expect(200)).body.data).toEqual({ trust_auto_tag: false });

    const entryId = await insertEntry();
    const created = await post(jobsUrl, { kind: 'kb.auto_tag', entry_id: entryId }).expect(202);
    await runWorker(created.body.data.job_id as string);

    await post(`${jobsUrl}/${created.body.data.job_id}/apply`, {}, other).expect(404);
    await post(`${jobsUrl}/${created.body.data.job_id}/dismiss`, {}, other).expect(404);
  });

  it('开启自动标：kb.auto_tag 成功后自动 apply（merge_empty_only），审计含作者/job/应用条数，重复 apply 回放', async () => {
    await put(settingsUrl, { trust_auto_tag: true }).expect(200);
    const entryId = await insertEntry({ text: '星际战争与伏笔交织，星海帝国以量子航道立国。' });

    const created = await post(jobsUrl, { kind: 'kb.auto_tag', entry_id: entryId }).expect(202);
    const jobId = created.body.data.job_id as string;
    await runWorker(jobId);

    const detail = await get(`${jobsUrl}/${jobId}`).expect(200);
    expect(detail.body.data.status).toBe('succeeded');
    expect(detail.body.data.consume_action).toBe('accept');
    expect(detail.body.data.consumed_at).not.toBeNull();
    const meta = (detail.body.data.result as { meta?: { auto_apply?: unknown } }).meta;
    expect(knowledgeAutoApplyMetaSchema.safeParse(meta!.auto_apply).success).toBe(true);
    expect(meta!.auto_apply).toMatchObject({
      status: 'applied',
      tag_mode: 'merge_empty_only',
      applied_count: 1,
      entry_ids: [entryId]
    });
    expect(await entryTagCount(entryId)).toBeGreaterThan(0);

    const audits = await dataSource.query<{ actor_id: string; detail: Record<string, unknown> }[]>(
      "SELECT actor_id, detail FROM audit_logs WHERE action = 'knowledge_job_apply' AND target_id = $1",
      [jobId]
    );
    expect(audits).toHaveLength(1);
    expect(audits[0]!.actor_id).toBe(session.id);
    expect(audits[0]!.detail).toMatchObject({
      operator: 'system',
      trust_auto_tag: true,
      tag_mode: 'merge_empty_only',
      applied_count: 1,
      applied_entry_ids: [entryId]
    });

    // 幂等：自动 apply 后作者再 apply → 200 回放，不重复写标签、不重复审计
    const tagsBefore = await entryTagCount(entryId);
    const replay = await post(`${jobsUrl}/${jobId}/apply`, {}).expect(200);
    expect(replay.body.data).toMatchObject({ consume_action: 'accept', job_id: jobId });
    expect(await entryTagCount(entryId)).toBe(tagsBefore);
    const auditsAfter = await dataSource.query(
      "SELECT 1 FROM audit_logs WHERE action = 'knowledge_job_apply' AND target_id = $1",
      [jobId]
    );
    expect(auditsAfter).toHaveLength(1);
  });

  it('关闭（默认 off）：只产建议不写标签，人工 apply 才落库', async () => {
    const entryId = await insertEntry();

    const created = await post(jobsUrl, { kind: 'kb.auto_tag', entry_id: entryId }).expect(202);
    const jobId = created.body.data.job_id as string;
    await runWorker(jobId);

    const detail = await get(`${jobsUrl}/${jobId}`).expect(200);
    expect(detail.body.data.consume_action).toBeNull();
    expect((detail.body.data.result as { meta?: Record<string, unknown> }).meta).not.toHaveProperty('auto_apply');
    expect(await entryTagCount(entryId)).toBe(0);

    await post(`${jobsUrl}/${jobId}/apply`, {}).expect(200);
    expect(await entryTagCount(entryId)).toBeGreaterThan(0);
  });

  it('不扩散：开启后 kb.link_suggest 仍不自动建边', async () => {
    await put(settingsUrl, { trust_auto_tag: true }).expect(200);
    const sourceId = await insertEntry({
      title: '星海航道',
      text: '星海帝国以量子航道立国，量子航道连接各大星区，是帝国命脉。'
    });
    await insertEntry({
      title: '量子航道',
      text: '量子航道是星海帝国立国的根基，连接各大星区，属帝国命脉。'
    });

    const created = await post(jobsUrl, { kind: 'kb.link_suggest', entry_id: sourceId }).expect(202);
    const jobId = created.body.data.job_id as string;
    await runWorker(jobId);

    const detail = await get(`${jobsUrl}/${jobId}`).expect(200);
    expect(detail.body.data.status).toBe('succeeded');
    expect(detail.body.data.consume_action).toBeNull();
    const links = await dataSource.query(
      'SELECT 1 FROM knowledge_entry_links WHERE source_entry_id = $1',
      [sourceId]
    );
    expect(links).toHaveLength(0);
  });
});
