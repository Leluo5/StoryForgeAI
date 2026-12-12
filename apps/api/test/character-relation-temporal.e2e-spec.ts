import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { clearAuthTables, destroyTestDatabase, testDatabaseUrl } from './test-database';

const databaseUrl = testDatabaseUrl();
process.env.NODE_ENV = 'test';
process.env.DATABASE_URL = databaseUrl;

// RA-4 T06 关系时序 e2e（真实 PostgreSQL）
// 真源：技术方案 §3.2/§3.4、任务规划 T06、门禁 G3
// 覆盖：三端点；未登录 401；跨作品 404；区间重叠 409；当前章节视图 vs 全书视图；
// 开关关闭时忽略区间。
describe('character relation temporal (RA-4 T06, real PostgreSQL)', () => {
  let app: INestApplication;
  let dataSource: DataSource;
  let migrationDataSource: DataSource;
  let session: { cookie: string; csrf: string; token: string };
  let authorId: string;
  let workId: string;
  let chapterId: string;
  let typeId: string;
  let characterA: string;
  let characterB: string;
  let originalFlag: boolean;

  beforeAll(async () => {
    const [{ AppModule }, { configureApp }, { createDataSource }, { env }] = await Promise.all([
      import('../src/app.module'),
      import('../src/app.setup'),
      import('../src/database/data-source'),
      import('../src/config/env')
    ]);
    // isolate: false 单进程共享 env 模块：保存/恢复开关，避免泄漏到其他测试文件
    originalFlag = env.CHARACTER_TEMPORAL_RELATIONS;
    env.CHARACTER_TEMPORAL_RELATIONS = true;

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
    const { env } = await import('../src/config/env');
    env.CHARACTER_TEMPORAL_RELATIONS = true;
    await bootstrap();
  });

  afterAll(async () => {
    const { env } = await import('../src/config/env');
    env.CHARACTER_TEMPORAL_RELATIONS = originalFlag;
    await app.close();
    await destroyTestDatabase(migrationDataSource);
  });

  async function bootstrap(): Promise<void> {
    const [{ AuthorEntity }, { PasswordService }, { WorkService }, { ChapterEntity }, { CharacterEntity }] =
      await Promise.all([
        import('../src/database/author.entity'),
        import('../src/auth/password.service'),
        import('../src/writing/work.service'),
        import('../src/database/chapter.entity'),
        import('../src/database/character.entity')
      ]);
    const passwordHash = await new PasswordService().hash('correct horse');
    const author = await dataSource.getRepository(AuthorEntity).save({
      email: `temporal-${randomUUID()}@example.com`,
      display_name: 'Temporal Author',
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
      title: '时序作品',
      description: ''
    });
    workId = created.work.id;
    chapterId = created.first_chapter_id;
    // 固定首章 position，便于区间断言
    await dataSource.getRepository(ChapterEntity).update({ id: chapterId }, { position: 5 });

    // 关系类型：走既有端点创建，避免依赖种子
    const typeResponse = await post(`/api/v1/works/${workId}/character-relation-types`, {
      code: 'test_close_friend',
      label: '挚友',
      group_key: 'emotion',
      group_label: '情感',
      directed: false
    }).expect(201);
    typeId = typeResponse.body.data.id as string;

    const charRepo = dataSource.getRepository(CharacterEntity);
    const charA = await charRepo.save(
      charRepo.create({
        id: randomUUID(),
        work_id: workId,
        name: '林砚',
        name_key: '林砚',
        personality: '',
        experience: '',
        attributes: [],
        status: 'active',
        origin: 'manual',
        version: 1
      })
    );
    const charB = await charRepo.save(
      charRepo.create({
        id: randomUUID(),
        work_id: workId,
        name: '沈昭',
        name_key: '沈昭',
        personality: '',
        experience: '',
        attributes: [],
        status: 'active',
        origin: 'manual',
        version: 1
      })
    );
    characterA = charA.id;
    characterB = charB.id;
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

  const relationsUrl = (characterId: string) =>
    `/api/v1/works/${workId}/characters/${characterId}/relations`;

  it('rejects unauthenticated relation requests with 401', async () => {
    await request(app.getHttpServer()).get(relationsUrl(characterA)).expect(401);
    await request(app.getHttpServer())
      .post(relationsUrl(characterA))
      .send({ target_id: characterB, type_id: typeId })
      .expect(401);
  });

  it('creates a temporal relation and lists it in both views', async () => {
    const created = await post(relationsUrl(characterA), {
      target_id: characterB,
      type_id: typeId,
      valid_from_position: 5,
      valid_to_position: null,
      change_reason: '结为挚友'
    }).expect(201);
    expect(created.body.data.created).toBe(true);

    const bookView = await get(relationsUrl(characterA)).expect(200);
    expect(bookView.body.data).toHaveLength(1);

    const chapterView = await get(`${relationsUrl(characterA)}?chapterId=${chapterId}`).expect(200);
    expect(chapterView.body.data).toHaveLength(1);
    expect(chapterView.body.data[0].valid_from_position).toBe(5);
  });

  it('rejects overlapping ranges with 409', async () => {
    await post(relationsUrl(characterA), {
      target_id: characterB,
      type_id: typeId,
      valid_from_position: 1,
      valid_to_position: 5
    }).expect(201);

    const conflict = await post(relationsUrl(characterA), {
      target_id: characterB,
      type_id: typeId,
      valid_from_position: 3,
      valid_to_position: 7
    }).expect(409);
    // 全局异常过滤器包成 { error: { code, message, details } }
    expect(conflict.body.error.details.code).toBe('RELATION_RANGE_OVERLAP');
    expect(Array.isArray(conflict.body.error.details.conflicts)).toBe(true);
    expect(conflict.body.error.details.conflicts.length).toBeGreaterThan(0);
  });

  it('hides expired edges from the current chapter view', async () => {
    await post(relationsUrl(characterA), {
      target_id: characterB,
      type_id: typeId,
      valid_from_position: 1,
      valid_to_position: 5
    }).expect(201);

    const chapterView = await get(`${relationsUrl(characterA)}?chapterId=${chapterId}`).expect(200);
    expect(chapterView.body.data).toHaveLength(0);

    const bookView = await get(relationsUrl(characterA)).expect(200);
    expect(bookView.body.data).toHaveLength(1);
  });

  it('patches the end position and rejects invalid ranges', async () => {
    const created = await post(relationsUrl(characterA), {
      target_id: characterB,
      type_id: typeId,
      valid_from_position: 1,
      valid_to_position: null
    }).expect(201);
    const relationId = created.body.data.id as string;

    const patched = await patch(`${relationsUrl(characterA)}/${relationId}`, {
      valid_to_position: 3,
      change_reason: '关系降温'
    }).expect(200);
    expect(patched.body.data.valid_to_position).toBe(3);

    // 起始晚于结束 → 契约层 422
    await patch(`${relationsUrl(characterA)}/${relationId}`, { valid_to_position: 0 }).expect(422);
  });

  it('ignores ranges when the flag is off', async () => {
    await post(relationsUrl(characterA), {
      target_id: characterB,
      type_id: typeId,
      valid_from_position: 1,
      valid_to_position: 5
    }).expect(201);

    const { env } = await import('../src/config/env');
    env.CHARACTER_TEMPORAL_RELATIONS = false;
    try {
      // 开关关闭：带 chapterId 也返回全书视图（忽略区间）
      const chapterView = await get(`${relationsUrl(characterA)}?chapterId=${chapterId}`).expect(200);
      expect(chapterView.body.data).toHaveLength(1);
    } finally {
      env.CHARACTER_TEMPORAL_RELATIONS = true;
    }
  });

  it('returns 404 for characters outside the work', async () => {
    const [{ WorkService }, { CharacterEntity }] = await Promise.all([
      import('../src/writing/work.service'),
      import('../src/database/character.entity')
    ]);
    const other = await new WorkService(dataSource).create(authorId, {
      title: '他人作品',
      description: ''
    });
    const charRepo = dataSource.getRepository(CharacterEntity);
    const foreign = await charRepo.save(
      charRepo.create({
        id: randomUUID(),
        work_id: other.work.id,
        name: '外来角色',
        name_key: '外来角色',
        personality: '',
        experience: '',
        attributes: [],
        status: 'active',
        origin: 'manual',
        version: 1
      })
    );

    await post(relationsUrl(characterA), {
      target_id: foreign.id,
      type_id: typeId
    }).expect(404);
  });
});
