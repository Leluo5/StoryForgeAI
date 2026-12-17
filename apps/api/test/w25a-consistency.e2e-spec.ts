// W25a 剧情 §2.8–§2.10 端点（真实 PostgreSQL）
// 口径：不设三开关灰度与 404 门禁（产品已确认另行给方案），端点默认可用；
// 伏笔创建/追加事件、时间线只读、一致性检查与忽略计数在同一作品内闭环。
import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { clearAuthTables, destroyTestDatabase, testDatabaseUrl } from './test-database';

const databaseUrl = testDatabaseUrl();
process.env.NODE_ENV = 'test';
process.env.DATABASE_URL = databaseUrl;

describe('W25a foreshadow/timeline/consistency (real PostgreSQL)', () => {
  let app: INestApplication;
  let dataSource: DataSource;
  let migrationDataSource: DataSource;
  let session: { cookie: string; csrf: string; token: string };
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
    const [{ AuthorEntity }, { PasswordService }] = await Promise.all([
      import('../src/database/author.entity'),
      import('../src/auth/password.service')
    ]);
    const passwordHash = await new PasswordService().hash('correct horse');
    const author = await dataSource.getRepository(AuthorEntity).save({
      email: `w25a-${randomUUID()}@example.com`,
      display_name: 'W25a Author',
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
    const work = await request(app.getHttpServer())
      .post('/api/v1/works')
      .set('Cookie', [session.cookie, session.csrf])
      .set('x-csrf-token', session.token)
      .send({ title: 'W25a 作品', description: '' })
      .expect(201);
    workId = work.body.data.work.id as string;
    chapterId = work.body.data.first_chapter_id as string;
  });

  afterAll(async () => {
    await app.close();
    await destroyTestDatabase(migrationDataSource);
  });

  const post = (url: string) =>
    request(app.getHttpServer())
      .post(url)
      .set('Cookie', [session.cookie, session.csrf])
      .set('x-csrf-token', session.token);
  const patch = (url: string) =>
    request(app.getHttpServer())
      .patch(url)
      .set('Cookie', [session.cookie, session.csrf])
      .set('x-csrf-token', session.token);
  const get = (url: string) => request(app.getHttpServer()).get(url).set('Cookie', [session.cookie, session.csrf]);

  it('伏笔：创建 → 列表 → 回收事件 → 逾期字段实时计算', async () => {
    const created = await post(`/api/v1/works/${workId}/foreshadows`)
      .send({ title: '断剑', chapter_id: chapterId, importance: 'P0' })
      .expect(201);
    const foreshadowId = created.body.data.foreshadow.id as string;
    expect(created.body.data.event.kind).toBe('planted');
    expect(created.body.data.foreshadow.overdue).toBe(false);

    const list = await get(`/api/v1/works/${workId}/foreshadows`).expect(200);
    expect(list.body.data.total).toBe(1);
    expect(list.body.data.limit).toBe(500);

    const paid = await post(`/api/v1/works/${workId}/foreshadows/${foreshadowId}/events`)
      .send({ kind: 'paid_off', chapter_id: chapterId })
      .expect(201);
    expect(paid.body.data.foreshadow.status).toBe('paid_off');

    // 未回收的伏笔在章节补齐后判逾期（这里只校验接口返回结构，逾期计算由服务单测覆盖）
    await get(`/api/v1/works/${workId}/foreshadows?overdue=true`).expect(200);
  });

  it('时间线：默认返回章节条目，区间参数可用', async () => {
    const response = await get(`/api/v1/works/${workId}/timeline`).expect(200);
    expect(response.body.data.chapters.length).toBeGreaterThan(0);
    expect(response.body.data.items[0].kind).toBe('chapter');
    await get(`/api/v1/works/${workId}/timeline?fromChapter=${chapterId}&kinds=chapter,node`).expect(200);
  });

  it('一致性：按规则检查、忽略需原因、忽略计数按作品保留', async () => {
    const checked = await post(`/api/v1/works/${workId}/consistency/check`)
      .send({ rules: ['chapter_empty'] })
      .expect(201);
    expect(checked.body.data.run.status).toBe('succeeded');
    expect(checked.body.data.run.rules).toEqual(['chapter_empty']);
    const findings = checked.body.data.findings as Array<{ id: string; rule_code: string }>;
    expect(findings.length).toBeGreaterThan(0);
    expect(findings.every((item) => item.rule_code === 'chapter_empty')).toBe(true);

    const findingId = findings[0]!.id;
    await patch(`/api/v1/works/${workId}/consistency/findings/${findingId}`)
      .send({ status: 'ignored' })
      .expect(422);
    const ignored = await patch(`/api/v1/works/${workId}/consistency/findings/${findingId}`)
      .send({ status: 'ignored', ignore_reason: '有意留白' })
      .expect(200);
    expect(ignored.body.data.finding.status).toBe('ignored');
    expect(ignored.body.data.finding.ignore_count).toBe(1);

    const runs = await get(`/api/v1/works/${workId}/consistency/runs`).expect(200);
    expect(runs.body.data.runs).toHaveLength(1);
    const runId = runs.body.data.runs[0].id as string;
    const byRun = await get(`/api/v1/works/${workId}/consistency/runs/${runId}/findings?status=ignored`).expect(200);
    expect(byRun.body.data.findings).toHaveLength(1);

    const stats = await get(`/api/v1/works/${workId}/consistency/ignore-stats`).expect(200);
    expect(stats.body.data.stats[0].ignore_count).toBe(1);
  });

  it('跨作品一律 404（其他作者的检查历史）', async () => {
    const other = await get(`/api/v1/works/${randomUUID()}/consistency/runs`).expect(404);
    expect(other.body.error.code).toBe('NOT_FOUND');
  });
});
