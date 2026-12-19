// W25a 剧情 §2.8–§2.10 端点（真实 PostgreSQL）
// 口径：三开关 PLOT_FORESHADOW / PLOT_TIMELINE / PLOT_CONSISTENCY 默认关，关闭态端点 404；
// 此处显式开启后验证伏笔创建/追加事件、时间线只读、一致性检查与忽略计数在同一作品内闭环，
// 末尾覆盖三开关关闭与逐开关独立性（关闭后数据保留，重开即可用）。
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
  let originalFlags: { foreshadow: boolean; timeline: boolean; consistency: boolean };

  beforeAll(async () => {
    const [{ AppModule }, { configureApp }, { createDataSource }, { env }] = await Promise.all([
      import('../src/app.module'),
      import('../src/app.setup'),
      import('../src/database/data-source'),
      import('../src/config/env')
    ]);
    // isolate: false 单进程共享 env 模块：保存/恢复开关，避免泄漏到其他测试文件
    originalFlags = {
      foreshadow: env.PLOT_FORESHADOW,
      timeline: env.PLOT_TIMELINE,
      consistency: env.PLOT_CONSISTENCY
    };
    env.PLOT_FORESHADOW = true;
    env.PLOT_TIMELINE = true;
    env.PLOT_CONSISTENCY = true;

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
    env.PLOT_FORESHADOW = true;
    env.PLOT_TIMELINE = true;
    env.PLOT_CONSISTENCY = true;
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
    const { env } = await import('../src/config/env');
    env.PLOT_FORESHADOW = originalFlags.foreshadow;
    env.PLOT_TIMELINE = originalFlags.timeline;
    env.PLOT_CONSISTENCY = originalFlags.consistency;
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
  const del = (url: string) =>
    request(app.getHttpServer())
      .delete(url)
      .set('Cookie', [session.cookie, session.csrf])
      .set('x-csrf-token', session.token);
  const put = (url: string) =>
    request(app.getHttpServer())
      .put(url)
      .set('Cookie', [session.cookie, session.csrf])
      .set('x-csrf-token', session.token);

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

  // W1–W4 缺口 #1/#2/#3：角色称呼规则（显式开启）、段落定位字段、忽略状态三端点与跨 run 抑制
  it('角色称呼规则与忽略状态：开关门禁、定位字段、跨 run 抑制与解除', async () => {
    const { env } = await import('../src/config/env');
    const originalCharRules = env.PLOT_CONSISTENCY_CHARACTER_RULES;
    const originalIgnores = env.PLOT_CONSISTENCY_IGNORES;
    env.PLOT_CONSISTENCY_CHARACTER_RULES = false;
    env.PLOT_CONSISTENCY_IGNORES = false;
    try {
      // 默认关：显式请求角色规则 400（旧客户端不会传）
      const rejected = await post(`/api/v1/works/${workId}/consistency/check`)
        .send({ rules: ['character_alias_mixed'] })
        .expect(400);
      expect(rejected.body.error.details.code).toBe('CONSISTENCY_CHARACTER_RULES_DISABLED');
      // 忽略状态端点在 PLOT_CONSISTENCY_IGNORES 关闭时 404
      const ignoresDisabled = await get(`/api/v1/works/${workId}/consistency/ignores`).expect(404);
      expect(ignoresDisabled.body.error.details.code).toBe('PLOT_CONSISTENCY_IGNORES_DISABLED');

      env.PLOT_CONSISTENCY_CHARACTER_RULES = true;
      env.PLOT_CONSISTENCY_IGNORES = true;
      const [{ CharacterEntity }, { CharacterAliasEntity }, { ChapterEntity }] = await Promise.all([
        import('../src/database/character.entity'),
        import('../src/database/character-alias.entity'),
        import('../src/database/chapter.entity')
      ]);
      const character = await dataSource.getRepository(CharacterEntity).save({
        id: randomUUID(),
        work_id: workId,
        name: '林墨',
        name_key: '林墨',
        attributes: []
      });
      await dataSource.getRepository(CharacterAliasEntity).save({
        id: randomUUID(),
        work_id: workId,
        character_id: character.id,
        alias: '墨哥',
        alias_key: '墨哥'
      });
      const pid = randomUUID();
      await dataSource.getRepository(ChapterEntity).update(
        { id: chapterId },
        {
          document: {
            type: 'doc',
            content: [{
              type: 'paragraph',
              attrs: { pid },
              content: [{ type: 'text', text: '林墨走进客栈。墨哥笑了。林墨回头。' }]
            }]
          } as never
        }
      );

      const checked = await post(`/api/v1/works/${workId}/consistency/check`)
        .send({ rules: ['character_alias_mixed'] })
        .expect(201);
      expect(checked.body.data.run.rule_version).toBe('v2');
      const findings = checked.body.data.findings as Array<{
        id: string;
        fingerprint: string;
        paragraph_pid: string | null;
        offset: number | null;
        length: number | null;
        suppressed: boolean;
      }>;
      expect(findings).toHaveLength(1);
      expect(findings[0]?.paragraph_pid).toBe(pid);
      expect(findings[0]?.offset).toBe(7);
      expect(findings[0]?.length).toBe(2);
      expect(findings[0]?.suppressed).toBe(false);

      // 忽略后写入状态表，并跨 run 抑制（status 仍为 open，列表语义不变）
      await patch(`/api/v1/works/${workId}/consistency/findings/${findings[0]!.id}`)
        .send({ status: 'ignored', ignore_reason: '有意混用' })
        .expect(200);
      const listed = await get(`/api/v1/works/${workId}/consistency/ignores`).expect(200);
      expect(listed.body.data.ignores).toHaveLength(1);
      expect(listed.body.data.ignores[0].status).toBe('ignored');
      expect(listed.body.data.ignores[0].reason).toBe('有意混用');

      const rechecked = await post(`/api/v1/works/${workId}/consistency/check`)
        .send({ rules: ['character_alias_mixed'] })
        .expect(201);
      expect(rechecked.body.data.findings[0].suppressed).toBe(true);
      expect(rechecked.body.data.findings[0].status).toBe('open');

      // PUT 幂等 upsert（按指纹写入，覆盖原因），再按指纹解除（DELETE），计数保留
      const putIgnore = await put(`/api/v1/works/${workId}/consistency/ignores`)
        .send({
          rule_code: 'character_alias_mixed',
          fingerprint: findings[0]!.fingerprint,
          reason: '复核后仍忽略',
          status: 'ignored'
        })
        .expect(200);
      expect(putIgnore.body.data.ignore.status).toBe('ignored');
      expect(putIgnore.body.data.ignore.reason).toBe('复核后仍忽略');

      const removed = await del(
        `/api/v1/works/${workId}/consistency/ignores/${findings[0]!.fingerprint}`
      ).expect(200);
      expect(removed.body.data.removed).toBe(true);
      const after = await post(`/api/v1/works/${workId}/consistency/check`)
        .send({ rules: ['character_alias_mixed'] })
        .expect(201);
      expect(after.body.data.findings[0].suppressed).toBe(false);
      const stats = await get(`/api/v1/works/${workId}/consistency/ignore-stats`).expect(200);
      expect(stats.body.data.stats[0].ignore_count).toBe(1);

      // 迁移结构：entity_id 放开 + 三个定位列可空（若漂移则这里先失败）
      const columns = await dataSource.query(
        `SELECT column_name, is_nullable FROM information_schema.columns
          WHERE table_name = 'consistency_findings'
            AND column_name IN ('entity_id','paragraph_pid','offset','length')
          ORDER BY column_name`
      ) as Array<{ column_name: string; is_nullable: string }>;
      expect(columns).toEqual([
        { column_name: 'entity_id', is_nullable: 'YES' },
        { column_name: 'length', is_nullable: 'YES' },
        { column_name: 'offset', is_nullable: 'YES' },
        { column_name: 'paragraph_pid', is_nullable: 'YES' }
      ]);
    } finally {
      env.PLOT_CONSISTENCY_CHARACTER_RULES = originalCharRules;
      env.PLOT_CONSISTENCY_IGNORES = originalIgnores;
    }
  });

  it('三开关关闭：伏笔 / 时间线 / 一致性端点全部 404，既有路径不受影响', async () => {
    const { env } = await import('../src/config/env');
    env.PLOT_FORESHADOW = false;
    env.PLOT_TIMELINE = false;
    env.PLOT_CONSISTENCY = false;
    try {
      const foreshadowList = await get(`/api/v1/works/${workId}/foreshadows`).expect(404);
      expect(foreshadowList.body.error.details.code).toBe('PLOT_FORESHADOW_DISABLED');
      const foreshadowCreate = await post(`/api/v1/works/${workId}/foreshadows`)
        .send({ title: '断剑', chapter_id: chapterId })
        .expect(404);
      expect(foreshadowCreate.body.error.details.code).toBe('PLOT_FORESHADOW_DISABLED');

      const timeline = await get(`/api/v1/works/${workId}/timeline`).expect(404);
      expect(timeline.body.error.details.code).toBe('PLOT_TIMELINE_DISABLED');

      const check = await post(`/api/v1/works/${workId}/consistency/check`).send({}).expect(404);
      expect(check.body.error.details.code).toBe('PLOT_CONSISTENCY_DISABLED');
      const ignoreStats = await get(`/api/v1/works/${workId}/consistency/ignore-stats`).expect(404);
      expect(ignoreStats.body.error.details.code).toBe('PLOT_CONSISTENCY_DISABLED');

      // 关闭只停用端点，既有剧情树读取不受影响
      await get(`/api/v1/works/${workId}/tree`).expect(200);
    } finally {
      env.PLOT_FORESHADOW = true;
      env.PLOT_TIMELINE = true;
      env.PLOT_CONSISTENCY = true;
    }
  });

  it('逐开关开启只放行自身，其余仍 404', async () => {
    const { env } = await import('../src/config/env');
    env.PLOT_FORESHADOW = false;
    env.PLOT_TIMELINE = true;
    env.PLOT_CONSISTENCY = false;
    try {
      await get(`/api/v1/works/${workId}/timeline`).expect(200);
      const foreshadowList = await get(`/api/v1/works/${workId}/foreshadows`).expect(404);
      expect(foreshadowList.body.error.details.code).toBe('PLOT_FORESHADOW_DISABLED');
      const ignoreStats = await get(`/api/v1/works/${workId}/consistency/ignore-stats`).expect(404);
      expect(ignoreStats.body.error.details.code).toBe('PLOT_CONSISTENCY_DISABLED');
    } finally {
      env.PLOT_FORESHADOW = true;
      env.PLOT_TIMELINE = true;
      env.PLOT_CONSISTENCY = true;
    }
  });
});
