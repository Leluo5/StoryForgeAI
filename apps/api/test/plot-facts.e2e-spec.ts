import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { clearAuthTables, destroyTestDatabase, testDatabaseUrl } from './test-database';

const databaseUrl = testDatabaseUrl();
process.env.NODE_ENV = 'test';
process.env.DATABASE_URL = databaseUrl;

// M3c-6 T07 读者信息差地图 API 集成测试（真实 PostgreSQL）
// 真源：01-产品与设计/读者信息差地图设计.md §5.2 接口表、03-任务规划 T07。
// 覆盖：开关关闭全端点 404；未登录 401 / 缺 CSRF 403；事实 CRUD（列表/详情/创建/修改/归档）；
// 事件追加/列表/删除；矩阵 / 地图 / 体检；上限 409；请求契约 422；
// 静态路由先于参数路由（/overview、/matrix、/checkup 不被 :factId 吞掉）；I-01 章节版本不变；
// I-06 事件删除后状态重推；I-08 角色跨作品 404。
// 服务层行为（矩阵/体检推导）已在 src/plot/plot-facts.service.test.ts 覆盖，此处补端点层与写路径。

describe('plot facts endpoints (M3c-6 T07, real PostgreSQL)', () => {
  let app: INestApplication;
  let dataSource: DataSource;
  let migrationDataSource: DataSource;
  let session: { cookie: string; csrf: string; token: string };
  let authorId: string;
  let workId: string;
  let originalFlags: { plotInfoGap: boolean };

  beforeAll(async () => {
    const [{ AppModule }, { configureApp }, { createDataSource }, { env }] = await Promise.all([
      import('../src/app.module'),
      import('../src/app.setup'),
      import('../src/database/data-source'),
      import('../src/config/env')
    ]);
    // isolate: false 单进程共享 env 模块：保存/恢复开关，避免泄漏到其他测试文件
    originalFlags = { plotInfoGap: env.PLOT_INFO_GAP };
    env.PLOT_INFO_GAP = true;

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
    env.PLOT_INFO_GAP = true;
    await clearAuthTables(dataSource);
    await bootstrap();
  });

  afterAll(async () => {
    const { env } = await import('../src/config/env');
    env.PLOT_INFO_GAP = originalFlags.plotInfoGap;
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
      email: `plot-facts-${randomUUID()}@example.com`,
      display_name: 'Fact Author',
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
      title: '信息差作品',
      description: ''
    });
    workId = created.work.id;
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

  const factsUrl = () => `/api/v1/works/${workId}/plot-facts`;
  const factUrl = (factId: string) => `/api/v1/works/${workId}/plot-facts/${factId}`;
  const eventsUrl = (factId: string) => `/api/v1/works/${workId}/plot-facts/${factId}/events`;
  const eventUrl = (factId: string, eventId: string) =>
    `/api/v1/works/${workId}/plot-facts/${factId}/events/${eventId}`;

  /** 追加 count 个章节（独立卷，卷序递增），返回章节 id（按章序升序） */
  async function addChapters(count: number, volumePosition = 1): Promise<string[]> {
    const [{ VolumeEntity }, { ChapterEntity }] = await Promise.all([
      import('../src/database/volume.entity'),
      import('../src/database/chapter.entity')
    ]);
    const volume = await dataSource.getRepository(VolumeEntity).save(
      dataSource.getRepository(VolumeEntity).create({
        id: randomUUID(),
        work_id: workId,
        title: `信息差卷 ${volumePosition}`,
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

  /** 在当前作品创建角色，返回角色 id */
  async function addCharacter(name: string): Promise<string> {
    const [{ CharacterEntity }] = await Promise.all([import('../src/database/character.entity')]);
    const created = await dataSource.getRepository(CharacterEntity).save(
      dataSource.getRepository(CharacterEntity).create({
        id: randomUUID(),
        work_id: workId,
        name,
        name_key: name.toLowerCase(),
        attributes: [],
        profile_overrides: {}
      })
    );
    return created.id;
  }

  /** 建一个事实 + 返回 id */
  async function createFact(overrides: Record<string, unknown> = {}): Promise<string> {
    const created = await post(factsUrl(), {
      title: '关键事实',
      summary: '这是摘要',
      ...overrides
    }).expect(201);
    return created.body.data.fact.id as string;
  }

  it('开关关闭：全端点 404 PLOT_INFO_GAP_DISABLED，旧路径不受影响', async () => {
    const { env } = await import('../src/config/env');
    env.PLOT_INFO_GAP = false;
    try {
      await get(factsUrl()).expect(404);
      await get(`${factsUrl()}/overview`).expect(404);
      await get(factUrl('any-id')).expect(404);
      await post(factsUrl(), { title: 'x' }).expect(404);
      await patch(factUrl('any-id'), { title: 'y' }).expect(404);
      await del(factUrl('any-id')).expect(404);
      await get(eventsUrl('any-id')).expect(404);
      await get(`${factsUrl()}/events?chapter_id=${randomUUID()}`).expect(404);
      await post(eventsUrl('any-id'), { chapter_id: randomUUID(), event_type: 'reader_learn' }).expect(404);
      await del(eventUrl('any-id', 'any-event')).expect(404);
      await get(`${factsUrl()}/matrix?chapter_id=${randomUUID()}`).expect(404);
      await get(`${factsUrl()}/checkup`).expect(404);
    } finally {
      env.PLOT_INFO_GAP = true;
    }
  });

  it('未登录读取 401，写入缺 CSRF 403', async () => {
    await request(app.getHttpServer()).get(factsUrl()).expect(401);
    await request(app.getHttpServer())
      .post(factsUrl())
      .set('Cookie', [session.cookie, session.csrf])
      .send({ title: 'x' })
      .expect(403);
  });

  it('事实创建与列表：默认列出 active，status/q 过滤可用', async () => {
    const first = await createFact({ title: '第一事实' });
    await createFact({ title: '第二事实' });
    // 归档一个
    await del(factUrl(first)).expect(200);

    const all = await get(factsUrl()).expect(200);
    expect(all.body.data.facts).toHaveLength(1); // 默认不含 archived
    expect(all.body.data.facts[0].title).toBe('第二事实');

    const archived = await get(`${factsUrl()}?status=archived`).expect(200);
    expect(archived.body.data.facts).toHaveLength(1);
    expect(archived.body.data.facts[0].status).toBe('archived');

    const q = await get(`${factsUrl()}?q=第一`).expect(200);
    expect(q.body.data.facts).toHaveLength(0); // 第一事实已归档，active 过滤下无结果

    const qActive = await get(`${factsUrl()}?q=第二`).expect(200);
    expect(qActive.body.data.facts).toHaveLength(1);
  });

  it('事实详情：存在返回、不存在 404、跨作品 404', async () => {
    const factId = await createFact({ title: '详情事实' });
    const detail = await get(factUrl(factId)).expect(200);
    expect(detail.body.data.fact).toMatchObject({ id: factId, title: '详情事实', status: 'active' });

    await get(factUrl(randomUUID())).expect(404);

    const { WorkService } = await import('../src/writing/work.service');
    const other = await new WorkService(dataSource).create(authorId, {
      title: '另一作品',
      description: ''
    });
    await get(`/api/v1/works/${other.work.id}/plot-facts/${factId}`).expect(404);
  });

  it('事实修改：字段更新、空补丁 422、不存在 404', async () => {
    const factId = await createFact({ title: '原标题' });
    const patched = await patch(factUrl(factId), { title: '新标题', summary: '新摘要' }).expect(200);
    expect(patched.body.data.fact).toMatchObject({ title: '新标题', summary: '新摘要' });

    await patch(factUrl(factId), {}).expect(422);
    await patch(factUrl(randomUUID()), { title: 'x' }).expect(404);
  });

  it('事实归档：归档后列表不含、重复归档 404', async () => {
    const factId = await createFact();
    const archived = await del(factUrl(factId)).expect(200);
    expect(archived.body.data).toEqual({ archived: true });

    const detail = await get(factUrl(factId)).expect(200);
    expect(detail.body.data.fact.status).toBe('archived');
    await del(factUrl(factId)).expect(404);
  });

  it('上限：超过 50 条 active 返回 409 PLOT_FACT_LIMIT', async () => {
    for (let i = 0; i < 50; i += 1) {
      await createFact({ title: `事实${i}` });
    }
    const overflow = await post(factsUrl(), { title: '溢出' }).expect(409);
    expect(overflow.body.error.code).toBe('CONFLICT');
    expect(overflow.body.error.details.code).toBe('PLOT_FACT_LIMIT');
  });

  it('请求契约：标题空、字段越界、非法事件类型均 422', async () => {
    await post(factsUrl(), { title: '' }).expect(422);
    await post(factsUrl(), { title: 'x'.repeat(101) }).expect(422);
    const factId = await createFact();
    // reader_learn 携带角色 → 422（互斥约束）
    await post(eventsUrl(factId), {
      chapter_id: randomUUID(),
      character_id: randomUUID(),
      event_type: 'reader_learn'
    }).expect(422);
    // 非 reader_learn 不携带角色 → 422
    await post(eventsUrl(factId), {
      chapter_id: randomUUID(),
      event_type: 'character_learn'
    }).expect(422);
  });

  it('事件追加与列表：按事实回读，reader_learn 无角色、其余有角色', async () => {
    const chapters = await addChapters(2);
    const factId = await createFact();
    const alice = await addCharacter('爱丽丝');

    await post(eventsUrl(factId), {
      chapter_id: chapters[0]!,
      event_type: 'reader_learn',
      note: '读者获知'
    }).expect(201);
    await post(eventsUrl(factId), {
      chapter_id: chapters[1]!,
      character_id: alice,
      event_type: 'character_learn',
      note: '爱丽丝获知'
    }).expect(201);

    const list = await get(eventsUrl(factId)).expect(200);
    expect(list.body.data.events).toHaveLength(2);
    expect(list.body.data.events[0]).toMatchObject({
      event_type: 'reader_learn',
      character_id: null,
      note: '读者获知'
    });
    expect(list.body.data.events[1]).toMatchObject({
      event_type: 'character_learn',
      character_id: alice
    });
  });

  it('本章事件：跨事实按章返回、缺参 422、未建章 404', async () => {
    const chapters = await addChapters(2);
    const alice = await addCharacter('爱丽丝');
    const firstFact = await createFact({ title: '事实一' });
    const secondFact = await createFact({ title: '事实二' });

    await post(eventsUrl(firstFact), {
      chapter_id: chapters[0]!,
      event_type: 'reader_learn'
    }).expect(201);
    await post(eventsUrl(secondFact), {
      chapter_id: chapters[0]!,
      character_id: alice,
      event_type: 'character_learn'
    }).expect(201);
    // 另一章的事件不应出现在本章结果中
    await post(eventsUrl(firstFact), {
      chapter_id: chapters[1]!,
      event_type: 'reader_learn'
    }).expect(201);

    const current = await get(`${factsUrl()}/events?chapter_id=${chapters[0]!}`).expect(200);
    expect(current.body.data.events).toHaveLength(2);
    expect(new Set(current.body.data.events.map((event: { fact_id: string }) => event.fact_id))).toEqual(
      new Set([firstFact, secondFact])
    );
    expect(
      current.body.data.events.every((event: { chapter_id: string }) => event.chapter_id === chapters[0]!)
    ).toBe(true);

    await get(`${factsUrl()}/events`).expect(422); // 缺 chapter_id
    await get(`${factsUrl()}/events?chapter_id=${randomUUID()}`).expect(404); // 未建章
  });

  it('事件追加校验：章节/角色跨作品 404 且不写入（I-08）', async () => {
    const chapters = await addChapters(1);
    const factId = await createFact();
    const alice = await addCharacter('跨作品');

    // 当前作品的章节 id 在其他作品不存在 —— 用本作品事实 + 跨作品角色
    const { WorkService } = await import('../src/writing/work.service');
    const other = await new WorkService(dataSource).create(authorId, {
      title: '另一作品',
      description: ''
    });
    const otherChapters = await addChaptersToWork(other.work.id, 1);
    const otherCharacter = await addCharacterToWork(other.work.id, '外人');

    // 章节属于其他作品 → 404
    await post(eventsUrl(factId), {
      chapter_id: otherChapters[0]!,
      character_id: alice,
      event_type: 'character_learn'
    }).expect(404);
    // 角色属于其他作品 → 404
    await post(eventsUrl(factId), {
      chapter_id: chapters[0]!,
      character_id: otherCharacter,
      event_type: 'character_learn'
    }).expect(404);

    const list = await get(eventsUrl(factId)).expect(200);
    expect(list.body.data.events).toEqual([]);
  });

  it('事件删除：删除后列表为空、重复删除 404，矩阵状态随之重推（I-06）', async () => {
    const chapters = await addChapters(2);
    const factId = await createFact();
    const alice = await addCharacter('爱丽丝');

    const event = await post(eventsUrl(factId), {
      chapter_id: chapters[1]!,
      character_id: alice,
      event_type: 'character_learn'
    }).expect(201);
    const eventId = event.body.data.event.id as string;

    // 截至第 2 章矩阵：爱丽丝 knows
    const matrix = await get(`${factsUrl()}/matrix?chapter_id=${chapters[1]!}`).expect(200);
    const factMatrix = matrix.body.data.matrix.find((m: { fact_id: string }) => m.fact_id === factId);
    expect(factMatrix.characters).toContainEqual(
      expect.objectContaining({ character_id: alice, state: 'knows' })
    );

    const removed = await del(eventUrl(factId, eventId)).expect(200);
    expect(removed.body.data).toEqual({ deleted: true });

    const after = await get(`${factsUrl()}/matrix?chapter_id=${chapters[1]!}`).expect(200);
    const afterMatrix = after.body.data.matrix.find((m: { fact_id: string }) => m.fact_id === factId);
    expect(afterMatrix.characters).toEqual([]);

    await del(eventUrl(factId, eventId)).expect(404);
  });

  it('矩阵：按目标章节截断，缺章序或未建章 404', async () => {
    const chapters = await addChapters(2);
    const factId = await createFact();
    await post(eventsUrl(factId), {
      chapter_id: chapters[0]!,
      event_type: 'reader_learn'
    }).expect(201);

    const matrix = await get(`${factsUrl()}/matrix?chapter_id=${chapters[1]!}`).expect(200);
    expect(matrix.body.data.matrix).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ fact_id: factId, chapter_id: chapters[1]!, reader_knows: true })
      ])
    );

    await get(`${factsUrl()}/matrix?chapter_id=${randomUUID()}`).expect(404);
    await get(`${factsUrl()}/matrix`).expect(422); // 缺 chapter_id
  });

  it('体检：无事件无问题、有事件可检出 F-03，fact_id 过滤', async () => {
    const chapters = await addChapters(1);
    const factId = await createFact();
    // 无 reader_learn → F-03
    const checkup = await get(`${factsUrl()}/checkup`).expect(200);
    const issue = checkup.body.data.issues.find((i: { code: string }) => i.code === 'F-03');
    expect(issue).toBeDefined();
    expect(issue.fact_id).toBe(factId);
    expect(checkup.body.data.summary.infos).toBeGreaterThanOrEqual(1);

    // fact_id 过滤
    const filtered = await get(`${factsUrl()}/checkup?fact_id=${factId}`).expect(200);
    expect(filtered.body.data.issues.every((i: { fact_id: string }) => i.fact_id === factId)).toBe(true);
  });

  it('静态路由先于参数路由：/overview、/matrix、/checkup 不被 :factId 吞掉（I-13）', async () => {
    await addChapters(1);
    await createFact();

    const overview = await get(`${factsUrl()}/overview`).expect(200);
    expect(Array.isArray(overview.body.data.overview)).toBe(true);

    const matrix = await get(`${factsUrl()}/matrix`).expect(422); // 缺 chapter_id，而非被当 fact id
    expect(matrix.body.error.code).toBe('VALIDATION_ERROR');

    const checkup = await get(`${factsUrl()}/checkup`).expect(200);
    expect(Array.isArray(checkup.body.data.issues)).toBe(true);
  });

  it('I-01 章节版本不变：事实与事件写操作不更新 chapters.version', async () => {
    const [{ ChapterEntity }] = await Promise.all([import('../src/database/chapter.entity')]);
    const chapters = await addChapters(2);
    const before = await dataSource.getRepository(ChapterEntity).findOneByOrFail({ id: chapters[0]! });
    const beforeVersion = before.version;

    const factId = await createFact();
    await post(eventsUrl(factId), {
      chapter_id: chapters[0]!,
      event_type: 'reader_learn'
    }).expect(201);

    const after = await dataSource.getRepository(ChapterEntity).findOneByOrFail({ id: chapters[0]! });
    expect(after.version).toBe(beforeVersion);
  });

  async function addChaptersToWork(targetWorkId: string, count: number): Promise<string[]> {
    const [{ VolumeEntity }, { ChapterEntity }] = await Promise.all([
      import('../src/database/volume.entity'),
      import('../src/database/chapter.entity')
    ]);
    const volume = await dataSource.getRepository(VolumeEntity).save(
      dataSource.getRepository(VolumeEntity).create({
        id: randomUUID(),
        work_id: targetWorkId,
        title: '另一作品卷',
        position: 1
      })
    );
    const ids: string[] = [];
    for (let i = 0; i < count; i += 1) {
      const chapter = await dataSource.getRepository(ChapterEntity).save(
        dataSource.getRepository(ChapterEntity).create({
          id: randomUUID(),
          work_id: targetWorkId,
          volume_id: volume.id,
          title: `外章 ${i + 1}`,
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

  async function addCharacterToWork(targetWorkId: string, name: string): Promise<string> {
    const [{ CharacterEntity }] = await Promise.all([import('../src/database/character.entity')]);
    const created = await dataSource.getRepository(CharacterEntity).save(
      dataSource.getRepository(CharacterEntity).create({
        id: randomUUID(),
        work_id: targetWorkId,
        name,
        name_key: name.toLowerCase(),
        attributes: [],
        profile_overrides: {}
      })
    );
    return created.id;
  }
});
