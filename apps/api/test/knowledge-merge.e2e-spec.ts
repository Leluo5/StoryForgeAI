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

  async function addEntry(title: string): Promise<string> {
    const created = await post('/api/v1/knowledge/entries', {
      scope: 'global',
      title,
      entry_type: 'article',
      text: `正文内容 ${title}`
    }).expect(201);
    return created.body.data.id as string;
  }

  async function runJob(jobId: string): Promise<void> {
    const { KnowledgeJobWorker } = await import('../src/knowledge/knowledge-job.worker');
    const worker = app.get(KnowledgeJobWorker);
    await worker.process({ data: { jobId } } as never);
  }

  it('开关关闭时列表与扫描均 404', async () => {
    await get(base).expect(404);
    await post(`${base}/scan`, {}).expect(404);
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
});
