import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { clearAuthTables, destroyTestDatabase, testDatabaseUrl } from './test-database';

const databaseUrl = testDatabaseUrl();
process.env.NODE_ENV = 'test';
process.env.DATABASE_URL = databaseUrl;

// M3c-6 T16 角色弧光接口集成测试（真实 PostgreSQL）
// 真源：01-产品与设计/角色弧光绑定设计.md §5.2 接口表 / §10 A-01–A-15、03-任务规划 T16。
// 覆盖：开关关闭 404；未登录 401 / 缺 CSRF 403；默认五阶段与 active 唯一（A-01/A-02）；
// 跨角色阶段 400（A-03）；删除被引用阶段 409（A-04）；交换顺序（A-11）；
// 体检 A-02/A-03/A-04/A-05（A-05–A-09）；归档解绑（A-12）；合并归档源弧光（A-14）；
// 导出再导入保留弧光与绑定（A-10/A-13）；/checkup 静态路由不被 :arcId 吞掉（A-15）。
// 纯规则组合已由 src/character/character-arc-checkup.test.ts 覆盖。

describe('character arc endpoints (M3c-6 T16, real PostgreSQL)', () => {
  let app: INestApplication;
  let dataSource: DataSource;
  let migrationDataSource: DataSource;
  let session: { cookie: string; csrf: string; token: string };
  let authorId: string;
  let workId: string;
  let originalArc: boolean;

  beforeAll(async () => {
    const [{ AppModule }, { configureApp }, { createDataSource }, { env }] = await Promise.all([
      import('../src/app.module'),
      import('../src/app.setup'),
      import('../src/database/data-source'),
      import('../src/config/env')
    ]);
    originalArc = env.CHARACTER_ARC;
    env.CHARACTER_ARC = true;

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
    env.CHARACTER_ARC = true;
    await clearAuthTables(dataSource);
    await bootstrap();
  });

  afterAll(async () => {
    const { env } = await import('../src/config/env');
    env.CHARACTER_ARC = originalArc;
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
      email: `character-arc-${randomUUID()}@example.com`,
      display_name: 'Arc Author',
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
    workId = (await new WorkService(dataSource).create(authorId, { title: '弧光作品', description: '' })).work.id;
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
  const put = (url: string, body: unknown = {}) =>
    request(app.getHttpServer())
      .put(url)
      .set('Cookie', [session.cookie, session.csrf])
      .set('x-csrf-token', session.token)
      .send(body as object);

  const charactersUrl = (id = workId) => `/api/v1/works/${id}/characters`;
  const arcsUrl = (characterId: string, id = workId) =>
    `/api/v1/works/${id}/characters/${characterId}/arcs`;
  const arcUrl = (arcId: string, id = workId) => `/api/v1/works/${id}/character-arcs/${arcId}`;
  const checkupUrl = (id = workId) => `/api/v1/works/${id}/character-arcs/checkup`;
  const growthUrl = (characterId: string, id = workId) =>
    `/api/v1/works/${id}/characters/${characterId}/growth-events`;

  async function createCharacter(name: string, id = workId): Promise<string> {
    const response = await post(charactersUrl(id), { name }).expect(201);
    return response.body.data.id as string;
  }

  async function createArc(characterId: string): Promise<{ id: string; stages: Array<{ id: string; name: string }> }> {
    const response = await post(arcsUrl(characterId), { name: '主弧光' }).expect(201);
    return { id: response.body.data.id as string, stages: response.body.data.stages as Array<{ id: string; name: string }> };
  }

  async function addEvent(characterId: string, body: Record<string, unknown>): Promise<string> {
    const response = await post(growthUrl(characterId), { title: '推进事件', ...body }).expect(201);
    return response.body.data.event.id as string;
  }

  async function insertChapter(title: string, position: number, id = workId): Promise<string> {
    const volumeId = randomUUID();
    await dataSource.query(
      `INSERT INTO volumes (id, work_id, title, position) VALUES ($1, $2, '卷一', 0)`,
      [volumeId, id]
    );
    const chapterId = randomUUID();
    await dataSource.query(
      `INSERT INTO chapters (id, work_id, volume_id, title, position, document, content_hash)
       VALUES ($1, $2, $3, $4, $5, '{}'::jsonb, $6)`,
      [chapterId, id, volumeId, title, position, 'a'.repeat(64)]
    );
    return chapterId;
  }

  async function createPlotNode(): Promise<string> {
    const tree = await post(`/api/v1/works/${workId}/plot-tree`, { title: '弧光树' }).expect(201);
    const version = tree.body.data.tree.version as number;
    const node = await post(`/api/v1/works/${workId}/plot-tree/nodes`, {
      title: '觉醒节点',
      content: '正文',
      attributes: {},
      position: { x: 0, y: 0 },
      expected_version: version
    }).expect(201);
    return node.body.data.node.id as string;
  }

  it('开关关闭时七端点 404，未登录 401，写入缺 CSRF 403', async () => {
    const { env } = await import('../src/config/env');
    const characterId = await createCharacter('开关角色');
    env.CHARACTER_ARC = false;
    const disabled = await get(arcsUrl(characterId)).expect(404);
    expect(disabled.body.error.details.code).toBe('CHARACTER_ARC_DISABLED');
    await post(arcsUrl(characterId), { name: '主弧光' }).expect(404);
    await get(checkupUrl()).expect(404);
    env.CHARACTER_ARC = true;

    await request(app.getHttpServer()).get(arcsUrl(characterId)).expect(401);
    await request(app.getHttpServer())
      .post(arcsUrl(characterId))
      .set('Cookie', [session.cookie, session.csrf])
      .send({ name: '主弧光' })
      .expect(403);
  });

  it('A-01/A-02：新建默认五阶段 active，第二条 409', async () => {
    const characterId = await createCharacter('林远');
    const created = await post(arcsUrl(characterId), { name: '林远·主线' }).expect(201);
    expect(created.body.data.status).toBe('active');
    expect(created.body.data.stages.map((item: { name: string }) => item.name)).toEqual([
      '起点', '转折', '低谷', '觉醒', '终局'
    ]);
    expect(created.body.data.stages.map((item: { position: number }) => item.position)).toEqual([1, 2, 3, 4, 5]);

    const conflict = await post(arcsUrl(characterId), { name: '第二条' }).expect(409);
    expect(conflict.body.error.details.code).toBe('CHARACTER_ARC_ALREADY_ACTIVE');
  });

  it('A-03：成长事件不能绑定其他角色的阶段', async () => {
    const first = await createCharacter('甲');
    const second = await createCharacter('乙');
    await createArc(first);
    await createArc(second);

    const secondArcResponse = await get(arcsUrl(second)).expect(200);
    const stageId = secondArcResponse.body.data[0].stages[0].id as string;
    const rejected = await post(growthUrl(first), { title: '越界绑定', arc_stage_id: stageId }).expect(400);
    expect(rejected.body.error.details.code).toBe('ARC_STAGE_NOT_FOUND');
  });

  it('A-04：删除被 active 事件引用的阶段返回 409，需先改绑', async () => {
    const characterId = await createCharacter('沈砚');
    const arc = await createArc(characterId);
    const eventId = await addEvent(characterId, { title: '起点事件', arc_stage_id: arc.stages[0]!.id });

    const stages = arc.stages.slice(1).map((stage) => ({ id: stage.id, name: stage.name, description: '' }));
    const rejected = await put(`${arcUrl(arc.id)}/stages`, { stages }).expect(409);
    expect(rejected.body.error.details.code).toBe('ARC_STAGE_IN_USE');

    await patch(growthUrl(characterId) + `/${eventId}`, { arc_stage_id: null }).expect(200);
    const accepted = await put(`${arcUrl(arc.id)}/stages`, { stages }).expect(200);
    expect(accepted.body.data.arc.stages).toHaveLength(4);
  });

  it('A-11：交换阶段 1 与 2 的顺序，可延迟唯一约束不冲突', async () => {
    const characterId = await createCharacter('顾青');
    const arc = await createArc(characterId);
    const [first, second, ...rest] = arc.stages;
    const swapped = [
      { id: second!.id, name: second!.name, description: '' },
      { id: first!.id, name: first!.name, description: '' },
      ...rest.map((stage) => ({ id: stage.id, name: stage.name, description: '' }))
    ];
    const response = await put(`${arcUrl(arc.id)}/stages`, { stages: swapped }).expect(200);
    const stages = response.body.data.arc.stages as Array<{ id: string; position: number }>;
    expect(stages.find((stage) => stage.id === second!.id)?.position).toBe(1);
    expect(stages.find((stage) => stage.id === first!.id)?.position).toBe(2);
  });

  it('A-05–A-08：体检检出 A-02 倒置、A-03 跳跃、A-04 未完成与 A-05 未落点', async () => {
    const characterId = await createCharacter('体检角色');
    const arc = await createArc(characterId);
    const nodeId = await createPlotNode();
    const chapter1 = await insertChapter('第一章', 0);
    const chapter2 = await insertChapter('第二章', 1);

    // 第 1 章绑阶段 4、第 2 章绑阶段 2 → A-02
    await addEvent(characterId, {
      title: '倒置一',
      chapter_id: chapter1,
      plot_node_id: nodeId,
      arc_stage_id: arc.stages[3]!.id
    });
    await addEvent(characterId, {
      title: '倒置二',
      chapter_id: chapter2,
      plot_node_id: nodeId,
      arc_stage_id: arc.stages[1]!.id
    });
    // 无章节绑定 → A-05
    await addEvent(characterId, { title: '未落点', arc_stage_id: arc.stages[2]!.id });

    const response = await get(checkupUrl() + `?character_id=${characterId}`).expect(200);
    const codes = (response.body.data.issues as Array<{ code: string }>).map((issue) => issue.code);
    expect(codes).toContain('A-02');
    expect(codes).toContain('A-05');
    // 终局阶段无事件且前面已有事件 → A-04
    expect(codes).toContain('A-04');
    expect(response.body.data.summary.errors).toBeGreaterThanOrEqual(1);
  });

  it('A-09 之外的 A-03：相邻事件阶段跨度大于 1 报跳跃', async () => {
    const characterId = await createCharacter('跳跃角色');
    const arc = await createArc(characterId);
    const nodeId = await createPlotNode();
    const chapter1 = await insertChapter('第一章', 0);
    const chapter2 = await insertChapter('第二章', 1);
    await addEvent(characterId, {
      title: '起点',
      chapter_id: chapter1,
      plot_node_id: nodeId,
      arc_stage_id: arc.stages[0]!.id
    });
    await addEvent(characterId, {
      title: '觉醒',
      chapter_id: chapter2,
      plot_node_id: nodeId,
      arc_stage_id: arc.stages[3]!.id
    });
    const response = await get(checkupUrl()).expect(200);
    const codes = (response.body.data.issues as Array<{ code: string }>).map((issue) => issue.code);
    expect(codes).toContain('A-03');
  });

  it('A-12：归档弧光把成长事件 arc_stage_id 置空，阶段保留', async () => {
    const characterId = await createCharacter('归档角色');
    const arc = await createArc(characterId);
    await addEvent(characterId, { title: '绑定事件', arc_stage_id: arc.stages[0]!.id });

    await patch(arcUrl(arc.id), { status: 'archived' }).expect(200);
    const events = await get(growthUrl(characterId)).expect(200);
    expect(events.body.data[0].arc_stage_id).toBeNull();
    const arcs = await get(arcsUrl(characterId)).expect(200);
    expect(arcs.body.data[0].status).toBe('archived');
    expect(arcs.body.data[0].stages).toHaveLength(5);
    await patch(arcUrl(arc.id), { status: 'archived' }).expect(409);
  });

  it('A-14：合并角色保留目标弧光，源弧光归档且事件解绑', async () => {
    const sourceId = await createCharacter('源角色');
    const targetId = await createCharacter('目标角色');
    const sourceArc = await createArc(sourceId);
    const targetArc = await createArc(targetId);
    const sourceEvent = await addEvent(sourceId, { title: '源事件', arc_stage_id: sourceArc.stages[0]!.id });

    await post(`${charactersUrl()}/${sourceId}/merge`, {
      target_character_id: targetId,
      keep_alias: true
    }).expect(200);

    const sourceArcs = await get(arcsUrl(sourceId)).expect(200);
    expect(sourceArcs.body.data[0].status).toBe('archived');
    const targetArcs = await get(arcsUrl(targetId)).expect(200);
    expect(targetArcs.body.data.find((item: { id: string }) => item.id === targetArc.id)?.status).toBe('active');
    const targetEvents = await get(growthUrl(targetId)).expect(200);
    const moved = (targetEvents.body.data as Array<{ id: string; arc_stage_id: string | null }>).find(
      (item) => item.id === sourceEvent
    );
    expect(moved?.arc_stage_id).toBeNull();
  });

  it('A-10/A-13：导出再导入角色包保留弧光、阶段与事件绑定', async () => {
    const { WorkService } = await import('../src/writing/work.service');
    const characterId = await createCharacter('导出角色');
    const arc = await createArc(characterId);
    await addEvent(characterId, { title: '导出事件', arc_stage_id: arc.stages[1]!.id });

    const exported = await get(`/api/v1/works/${workId}/character-portability/export`).expect(200);
    const file = exported.body.data;
    expect(file.arcs).toHaveLength(1);
    expect(file.arcs[0].stages).toHaveLength(5);
    expect(file.growth_events[0].arc_stage_local_id).toBe(file.arcs[0].stages[1].local_id);

    const secondWorkId = (await new WorkService(dataSource).create(authorId, {
      title: '导入作品',
      description: ''
    })).work.id;
    const preview = await post(`/api/v1/works/${secondWorkId}/character-portability/import/preview`, file).expect(200);
    const committed = await post(`/api/v1/works/${secondWorkId}/character-portability/import/commit`, {
      preview_job_id: preview.body.data.preview_job_id,
      idempotency_key: `arc-import-${randomUUID()}`,
      mode: 'merge',
      file
    }).expect(200);
    expect(committed.body.data.arcs).toBe(1);

    const characters = await get(charactersUrl(secondWorkId)).expect(200);
    const imported = (characters.body.data.items as Array<{ id: string; name: string }>).find(
      (item) => item.name === '导出角色'
    );
    expect(imported).toBeTruthy();
    const importedArcs = await get(arcsUrl(imported!.id, secondWorkId)).expect(200);
    expect(importedArcs.body.data[0].stages).toHaveLength(5);
    const importedEvents = await get(growthUrl(imported!.id, secondWorkId)).expect(200);
    expect(importedEvents.body.data[0].arc_stage_id).toBe(importedArcs.body.data[0].stages[1].id);
  });

  it('A-15：/character-arcs/checkup 命中体检而不被 :arcId 吞掉', async () => {
    const characterId = await createCharacter('路由角色');
    await createArc(characterId);
    const response = await get(checkupUrl()).expect(200);
    expect(Array.isArray(response.body.data.issues)).toBe(true);
  });
});
