import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { clearAuthTables, destroyTestDatabase, testDatabaseUrl } from './test-database';

const databaseUrl = testDatabaseUrl();
process.env.NODE_ENV = 'test';
process.env.DATABASE_URL = databaseUrl;

// M3c-6 T04 章末钩子 API 集成测试（真实 PostgreSQL）
// 真源：01-需求澄清 D1–D3、02-技术方案 §八（API 集成覆盖 D1–D18 的钩子组）、03-任务规划 T04
// 覆盖：开关关闭全端点 404；未登录 401 / 缺 CSRF 403；D1 槽位分配与上限 409、请求契约 422、
// 删除与归属；D1/D2 状态机（非法迁移 409 / paid 缺 payoff 400 / 重开需 confirm / 回收早于埋设 400）；
// D2 体检 HK-01 / HK-02 / HK-03 可检出；D3 章节级与作品级列表及过滤可用。
// 服务层行为（H-01–H-13）已在 src/plot/plot-hooks.service.test.ts 覆盖，此处只补端点层。

describe('chapter hooks endpoints (M3c-6 T04, real PostgreSQL)', () => {
  let app: INestApplication;
  let dataSource: DataSource;
  let migrationDataSource: DataSource;
  let session: { cookie: string; csrf: string; token: string };
  let authorId: string;
  let workId: string;
  let chapterId: string;
  let originalFlags: { plotHooks: boolean };

  beforeAll(async () => {
    const [{ AppModule }, { configureApp }, { createDataSource }, { env }] = await Promise.all([
      import('../src/app.module'),
      import('../src/app.setup'),
      import('../src/database/data-source'),
      import('../src/config/env')
    ]);
    // isolate: false 单进程共享 env 模块：保存/恢复开关，避免泄漏到其他测试文件
    originalFlags = { plotHooks: env.PLOT_HOOKS };
    env.PLOT_HOOKS = true;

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
    env.PLOT_HOOKS = true;
    await clearAuthTables(dataSource);
    await bootstrap();
  });

  afterAll(async () => {
    const { env } = await import('../src/config/env');
    env.PLOT_HOOKS = originalFlags.plotHooks;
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
      email: `plot-hooks-${randomUUID()}@example.com`,
      display_name: 'Hook Author',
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
      title: '钩子台账作品',
      description: ''
    });
    workId = created.work.id;
    chapterId = created.first_chapter_id;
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

  const chapterHooksUrl = () => `/api/v1/works/${workId}/chapters/${chapterId}/hooks`;
  const workHooksUrl = () => `/api/v1/works/${workId}/hooks`;
  const hookUrl = (chapter: string, hookId: string) =>
    `/api/v1/works/${workId}/chapters/${chapter}/hooks/${hookId}`;

  /** 在独立测试卷中追加 count 个章节，返回章节 id（按章序升序） */
  async function addChapters(count: number, volumePosition = 10): Promise<string[]> {
    const [{ VolumeEntity }, { ChapterEntity }] = await Promise.all([
      import('../src/database/volume.entity'),
      import('../src/database/chapter.entity')
    ]);
    const volume = await dataSource.getRepository(VolumeEntity).save(
      dataSource.getRepository(VolumeEntity).create({
        id: randomUUID(),
        work_id: workId,
        title: `体检卷 ${volumePosition}`,
        position: volumePosition
      })
    );
    const ids: string[] = [];
    for (let i = 0; i < count; i += 1) {
      const chapter = await dataSource.getRepository(ChapterEntity).save(
        dataSource.getRepository(ChapterEntity).create({
          id: randomUUID(),
          work_id: workId,
          volume_id: volume.id,
          title: `章 ${i + 1}`,
          position: i,
          document: { type: 'doc', content: [] } as never,
          version: 0,
          content_hash: 'x'
        })
      );
      ids.push(chapter.id);
    }
    return ids;
  }

  it('开关关闭：六端点全部 404 PLOT_HOOKS_DISABLED，旧路径不受影响', async () => {
    const { env } = await import('../src/config/env');
    env.PLOT_HOOKS = false;
    try {
      const read = await get(chapterHooksUrl()).expect(404);
      expect(read.body.error.code).toBe('NOT_FOUND');
      expect(read.body.error.details.code).toBe('PLOT_HOOKS_DISABLED');
      await post(chapterHooksUrl(), { hook_type: 'crisis', strength: 1 }).expect(404);
      await patch(`${chapterHooksUrl()}/any-hook-id`, { note: 'x' }).expect(404);
      await del(`${chapterHooksUrl()}/any-hook-id`).expect(404);
      await get(workHooksUrl()).expect(404);
      await get(`${workHooksUrl()}/checkup`).expect(404);
      // 旧路径（章节正文）不受钩子开关影响
      const chapter = await request(app.getHttpServer())
        .get(`/api/v1/works/${workId}/chapters/${chapterId}`)
        .set('Cookie', [session.cookie, session.csrf])
        .expect(200);
      expect(chapter.body.data).toMatchObject({ id: chapterId });
    } finally {
      env.PLOT_HOOKS = true;
    }
  });

  it('未登录读取 401，写入缺 CSRF 403', async () => {
    await request(app.getHttpServer()).get(chapterHooksUrl()).expect(401);
    await request(app.getHttpServer())
      .post(chapterHooksUrl())
      .set('Cookie', [session.cookie, session.csrf])
      .send({ hook_type: 'crisis', strength: 1 })
      .expect(403);
  });

  it('D1 槽位分配与上限：服务端分配 1–3，第 4 个返回 409 CHAPTER_HOOK_LIMIT', async () => {
    const created = await post(chapterHooksUrl(), {
      hook_type: 'crisis',
      strength: 2,
      note: '首章悬念'
    }).expect(201);
    expect(created.body.data.hook).toMatchObject({
      chapter_id: chapterId,
      slot: 1,
      hook_type: 'crisis',
      strength: 2,
      status: 'planned',
      payoff_chapter_id: null,
      note: '首章悬念'
    });

    const second = await post(chapterHooksUrl(), { hook_type: 'emotion', strength: 1 }).expect(201);
    expect(second.body.data.hook.slot).toBe(2);
    const third = await post(chapterHooksUrl(), { hook_type: 'twist', strength: 3 }).expect(201);
    expect(third.body.data.hook.slot).toBe(3);

    const overflow = await post(chapterHooksUrl(), { hook_type: 'info_gap', strength: 1 }).expect(409);
    expect(overflow.body.error.code).toBe('CONFLICT');
    expect(overflow.body.error.details.code).toBe('CHAPTER_HOOK_LIMIT');

    const listed = await get(chapterHooksUrl()).expect(200);
    expect(listed.body.data.hooks).toHaveLength(3);
    expect(listed.body.data.hooks.map((hook: { slot: number }) => hook.slot)).toEqual([1, 2, 3]);
  });

  it('D1 请求契约：slot 不接受客户端传入、强度越界与空补丁均 422', async () => {
    const withSlot = await post(chapterHooksUrl(), {
      hook_type: 'crisis',
      strength: 1,
      slot: 9
    }).expect(422);
    expect(withSlot.body.error.code).toBe('VALIDATION_ERROR');
    await post(chapterHooksUrl(), { hook_type: 'crisis', strength: 5 }).expect(422);
    await post(chapterHooksUrl(), { hook_type: 'unknown', strength: 1 }).expect(422);

    const created = await post(chapterHooksUrl(), { hook_type: 'crisis', strength: 1 }).expect(201);
    const emptyPatch = await patch(`${chapterHooksUrl()}/${created.body.data.hook.id}`, {}).expect(422);
    expect(emptyPatch.body.error.code).toBe('VALIDATION_ERROR');
  });

  it('D1/D2 状态机：非法迁移 409、paid 缺 payoff 400、重开需 confirm', async () => {
    const created = await post(chapterHooksUrl(), {
      hook_type: 'info_gap',
      strength: 3,
      payoff_chapter_id: chapterId
    }).expect(201);
    const hookId = created.body.data.hook.id as string;

    // planned → paid 跳级非法
    const skipped = await patch(`${chapterHooksUrl()}/${hookId}`, { status: 'paid' }).expect(409);
    expect(skipped.body.error.details.code).toBe('CHAPTER_HOOK_INVALID_TRANSITION');

    await patch(`${chapterHooksUrl()}/${hookId}`, { status: 'planted' }).expect(200);

    // 回收章节清空后转 paid：必须补填 payoff
    await patch(`${chapterHooksUrl()}/${hookId}`, { payoff_chapter_id: null }).expect(200);
    const missing = await patch(`${chapterHooksUrl()}/${hookId}`, { status: 'paid' }).expect(400);
    expect(missing.body.error.details.code).toBe('CHAPTER_HOOK_PAYOFF_REQUIRED');

    await patch(`${chapterHooksUrl()}/${hookId}`, { payoff_chapter_id: chapterId }).expect(200);
    const paid = await patch(`${chapterHooksUrl()}/${hookId}`, { status: 'paid' }).expect(200);
    expect(paid.body.data.hook.status).toBe('paid');

    // paid → planted 重新打开需要 confirm=true
    const reopened = await patch(`${chapterHooksUrl()}/${hookId}`, { status: 'planted' }).expect(409);
    expect(reopened.body.error.details.code).toBe('CHAPTER_HOOK_CONFIRM_REQUIRED');
    const confirmed = await patch(`${chapterHooksUrl()}/${hookId}`, {
      status: 'planted',
      confirm: true
    }).expect(200);
    expect(confirmed.body.data.hook.status).toBe('planted');
  });

  it('D1 删除：硬删后列表为空，重复删除与修改 404', async () => {
    const created = await post(chapterHooksUrl(), { hook_type: 'crisis', strength: 1 }).expect(201);
    const hookId = created.body.data.hook.id as string;
    const removed = await del(`${chapterHooksUrl()}/${hookId}`).expect(200);
    expect(removed.body.data).toEqual({ deleted: true });

    const listed = await get(chapterHooksUrl()).expect(200);
    expect(listed.body.data.hooks).toEqual([]);
    await del(`${chapterHooksUrl()}/${hookId}`).expect(404);
    await patch(`${chapterHooksUrl()}/${hookId}`, { note: 'x' }).expect(404);
  });

  it('回收章节：跨作品 404 且不写入，早于埋设 400', async () => {
    const { WorkService } = await import('../src/writing/work.service');
    const other = await new WorkService(dataSource).create(authorId, {
      title: '另一作品',
      description: ''
    });

    const crossWork = await post(chapterHooksUrl(), {
      hook_type: 'twist',
      strength: 1,
      payoff_chapter_id: other.first_chapter_id
    }).expect(404);
    expect(crossWork.body.error.code).toBe('NOT_FOUND');
    const listed = await get(chapterHooksUrl()).expect(200);
    expect(listed.body.data.hooks).toEqual([]);

    const chapters = await addChapters(2);
    const plantChapter = chapters[1]!;
    const payoffChapter = chapters[0]!;
    const created = await post(`/api/v1/works/${workId}/chapters/${plantChapter}/hooks`, {
      hook_type: 'crisis',
      strength: 2
    }).expect(201);
    const reversed = await patch(hookUrl(plantChapter, created.body.data.hook.id as string), {
      payoff_chapter_id: payoffChapter
    }).expect(400);
    expect(reversed.body.error.details.code).toBe('CHAPTER_HOOK_PAYOFF_BEFORE_PLANT');
  });

  it('D2 体检：连续强钩可检出 HK-01，HK-02 不误报，汇总自洽', async () => {
    const chapters = await addChapters(5);
    for (const chapter of chapters) {
      const created = await post(`/api/v1/works/${workId}/chapters/${chapter}/hooks`, {
        hook_type: 'crisis',
        strength: 3
      }).expect(201);
      await patch(hookUrl(chapter, created.body.data.hook.id as string), {
        status: 'planted'
      }).expect(200);
    }

    const result = await get(`${workHooksUrl()}/checkup`).expect(200);
    const issues = result.body.data.issues as Array<{ code: string }>;
    expect(issues.some((issue) => issue.code === 'HK-01')).toBe(true);
    expect(issues.some((issue) => issue.code === 'HK-02')).toBe(false);
    const summary = result.body.data.summary as {
      total: number;
      errors: number;
      warnings: number;
      infos: number;
    };
    expect(summary.warnings).toBeGreaterThanOrEqual(1);
    expect(summary.total).toBe(summary.errors + summary.warnings + summary.infos);
  });

  it('D2 体检：连续无钩可检出 HK-02', async () => {
    await addChapters(5);
    const result = await get(`${workHooksUrl()}/checkup`).expect(200);
    const issues = result.body.data.issues as Array<{ code: string; severity: string }>;
    expect(issues.some((issue) => issue.code === 'HK-02' && issue.severity === 'warning')).toBe(true);
    expect(issues.some((issue) => issue.code === 'HK-01')).toBe(false);
  });

  it('D2 体检：超期未回收可检出 HK-03 并定位钩子', async () => {
    const chapters = await addChapters(12);
    const first = chapters[0]!;
    const created = await post(`/api/v1/works/${workId}/chapters/${first}/hooks`, {
      hook_type: 'info_gap',
      strength: 1
    }).expect(201);
    const hookId = created.body.data.hook.id as string;
    await patch(hookUrl(first, hookId), { status: 'planted' }).expect(200);

    const result = await get(`${workHooksUrl()}/checkup`).expect(200);
    const issues = result.body.data.issues as Array<{ code: string; hook_id: string | null }>;
    const hk03 = issues.find((issue) => issue.code === 'HK-03');
    expect(hk03).toBeDefined();
    expect(hk03!.hook_id).toBe(hookId);
  });

  it('D3 展示：作品级列表与过滤、章节级列表可用', async () => {
    await post(chapterHooksUrl(), { hook_type: 'crisis', strength: 3 }).expect(201);
    const secondChapter = (await addChapters(1))[0]!;
    await post(`/api/v1/works/${workId}/chapters/${secondChapter}/hooks`, {
      hook_type: 'emotion',
      strength: 1
    }).expect(201);

    const all = await get(workHooksUrl()).expect(200);
    expect(all.body.data.hooks).toHaveLength(2);

    const byStrength = await get(`${workHooksUrl()}?strength=3`).expect(200);
    expect(byStrength.body.data.hooks).toHaveLength(1);
    expect(byStrength.body.data.hooks[0].strength).toBe(3);

    const byTypeAndStatus = await get(`${workHooksUrl()}?type=emotion&status=planned`).expect(200);
    expect(byTypeAndStatus.body.data.hooks).toHaveLength(1);
    expect(byTypeAndStatus.body.data.hooks[0].chapter_id).toBe(secondChapter);

    const chapterList = await get(chapterHooksUrl()).expect(200);
    expect(chapterList.body.data.hooks).toHaveLength(1);
  });
});