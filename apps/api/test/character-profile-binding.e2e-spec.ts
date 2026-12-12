import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { clearAuthTables, destroyTestDatabase, testDatabaseUrl } from './test-database';

const databaseUrl = testDatabaseUrl();
process.env.NODE_ENV = 'test';
process.env.DATABASE_URL = databaseUrl;

// RA-3 T04 角色档案绑定 API 四端点 e2e（真实 PostgreSQL，门禁 G2）
// 覆盖：401 未登录、写端点（PUT/POST）开关关闭 404、读端点不受开关影响、
//       GET profile 合并视图、GET profile-diff 逐字段可解释、
//       PUT profile-binding 切换/覆盖、POST rollback 回滚、跨作品 404、参数 400
describe('character profile binding API (real PostgreSQL)', () => {
  let app: INestApplication;
  let dataSource: DataSource;
  let migrationDataSource: DataSource;
  let session: { cookie: string; csrf: string; token: string };
  let authorId: string;
  let workId: string;
  let otherWorkId: string;
  let characterId: string;
  let globalEntryId: string;
  // env 必须在 DATABASE_URL 赋值后再解析（延迟 import）
  let bindingSwitch: { CHARACTER_BINDING_V2: boolean };
  let originalFlag: boolean;

  const GLOBAL_STRUCTURED = {
    name: '沈昭（全局）',
    identity: '全局身份',
    personality: ['谨慎', '内敛', '理性'],
    background:
      '这是一个足够长的全局背景描述，用于满足 character 条目 structured 字段的最小长度约束，超过一百个字符以确保合法。',
    relationships: [],
    speech_style: '全局语癖',
    arc: '全局弧光',
    abilities: ['洞察', '谋略'],
    aliases: ['昭儿'],
    key_quotes: ['全局名言'],
    notes: '全局笔记'
  };

  beforeAll(async () => {
    const [{ AppModule }, { configureApp }, { createDataSource }, envModule] = await Promise.all([
      import('../src/app.module'),
      import('../src/app.setup'),
      import('../src/database/data-source'),
      import('../src/config/env')
    ]);
    bindingSwitch = envModule.env;
    originalFlag = bindingSwitch.CHARACTER_BINDING_V2;
    migrationDataSource = createDataSource(databaseUrl);
    if (!migrationDataSource.isInitialized) await migrationDataSource.initialize();
    await migrationDataSource.runMigrations();
    await clearAuthTables(migrationDataSource);

    const module = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = module.createNestApplication();
    configureApp(app);
    await app.init();
    dataSource = module.get(DataSource);
  }, 180_000);

  beforeEach(async () => {
    bindingSwitch.CHARACTER_BINDING_V2 = true;
    await clearAuthTables(dataSource);
    await bootstrap();
  }, 180_000);

  afterAll(async () => {
    bindingSwitch.CHARACTER_BINDING_V2 = originalFlag;
    await app.close();
    await destroyTestDatabase(migrationDataSource);
  });

  async function bootstrap(): Promise<void> {
    const [{ AuthorEntity }, { PasswordService }, { WorkService }, { CharacterEntity }] =
      await Promise.all([
        import('../src/database/author.entity'),
        import('../src/auth/password.service'),
        import('../src/writing/work.service'),
        import('../src/database/character.entity')
      ]);
    const passwordHash = await new PasswordService().hash('correct horse');
    const author = await dataSource.getRepository(AuthorEntity).save({
      email: `profile-binding-${randomUUID()}@example.com`,
      display_name: 'Binding Author',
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

    const workService = new WorkService(dataSource);
    workId = (await workService.create(authorId, { title: '绑定作品', description: '' })).work.id;
    otherWorkId = (await workService.create(authorId, { title: '同作者另一作品', description: '' })).work.id;

    const character = await dataSource.getRepository(CharacterEntity).save(
      dataSource.getRepository(CharacterEntity).create({
        id: randomUUID(),
        work_id: workId,
        name: '沈昭',
        name_key: `bind_${randomUUID().slice(0, 8)}`,
        identity: '实例身份',
        personality: '实例人格',
        experience: '实例经历',
        age: 25,
        gender: '女',
        occupation: '谋士',
        origin: 'manual',
        version: 1
      })
    );
    characterId = character.id;

    globalEntryId = await createGlobalEntry(GLOBAL_STRUCTURED);
  }

  async function createGlobalEntry(structured: Record<string, unknown>): Promise<string> {
    const { KnowledgeEntryEntity } = await import('../src/database/knowledge-entry.entity');
    const repo = dataSource.getRepository(KnowledgeEntryEntity);
    const entry = await repo.save(
      repo.create({
        id: randomUUID(),
        owner_id: authorId,
        library_scope: 'global',
        work_id: null,
        entry_type: 'character',
        type_source: 'manual',
        title: '沈昭档案',
        title_key: randomUUID(),
        original_text: '原始素材',
        content_hash: randomUUID().replace(/-/g, '').padEnd(64, '0').slice(0, 64),
        search_text: '',
        structured,
        structure_status: 'ready',
        deleted_at: null,
        origin: 'manual',
        version: 1
      })
    );
    return entry.id;
  }

  const get = (url: string) =>
    request(app.getHttpServer()).get(url).set('Cookie', [session.cookie, session.csrf]);
  const put = (url: string, body: unknown = {}) =>
    request(app.getHttpServer())
      .put(url)
      .set('Cookie', [session.cookie, session.csrf])
      .set('x-csrf-token', session.token)
      .send(body as object);
  const post = (url: string, body: unknown = {}) =>
    request(app.getHttpServer())
      .post(url)
      .set('Cookie', [session.cookie, session.csrf])
      .set('x-csrf-token', session.token)
      .send(body as object);

  const base = () => `/api/v1/works/${workId}/characters/${characterId}`;
  const otherBase = () => `/api/v1/works/${otherWorkId}/characters/${characterId}`;

  it('requires session (401) for all four endpoints', async () => {
    await request(app.getHttpServer()).get(`${base()}/profile`).expect(401);
    await request(app.getHttpServer()).get(`${base()}/profile-diff`).expect(401);
    await request(app.getHttpServer()).put(`${base()}/profile-binding`).send({}).expect(401);
    await request(app.getHttpServer()).post(`${base()}/profile-binding/rollback`).expect(401);
  });

  it('read endpoints work with switch off, write endpoints 404', async () => {
    bindingSwitch.CHARACTER_BINDING_V2 = false;
    // 读端点仍可用
    await get(`${base()}/profile`).expect(200);
    await get(`${base()}/profile-diff`).expect(200);
    // 写端点 404
    await put(`${base()}/profile-binding`, { binding_mode: 'instance' }).expect(404);
    await post(`${base()}/profile-binding/rollback`).expect(404);
  });

  it('GET profile returns merged view with global + instance fields', async () => {
    await put(`${base()}/profile-binding`, {
      binding_mode: 'merged',
      source_character_id: globalEntryId,
      overrides: { identity: '覆盖身份' }
    }).expect(200);

    const res = await get(`${base()}/profile`).expect(200);
    expect(res.body.data).toMatchObject({
      has_binding: true,
      binding_mode: 'merged',
      source_character_id: globalEntryId
    });
    expect(res.body.data.merged.name).toBe('沈昭（全局）');
    expect(res.body.data.merged.identity).toBe('覆盖身份');
    expect(res.body.data.merged.arc).toBe('全局弧光');
    expect(res.body.data.merged.age).toBe(25);
  });

  it('GET profile-diff returns per-field explainable diff', async () => {
    await put(`${base()}/profile-binding`, {
      binding_mode: 'merged',
      source_character_id: globalEntryId,
      overrides: { identity: '覆盖身份', abilities: ['覆盖技能'] }
    }).expect(200);

    const res = await get(`${base()}/profile-diff`).expect(200);
    const byField = new Map(
      (res.body.data as Array<{ field: string }>).map((entry) => [entry.field, entry])
    );
    expect(byField.size).toBe(7);
    expect(byField.get('identity')).toMatchObject({
      effective_value: '覆盖身份',
      source: 'override'
    });
    expect(byField.get('name')).toMatchObject({
      effective_value: '沈昭（全局）',
      source: 'global'
    });
    expect(byField.get('background')).toMatchObject({
      effective_value: GLOBAL_STRUCTURED.background,
      source: 'global'
    });
  });

  it('PUT profile-binding switches mode with audit and rollback restores', async () => {
    await put(`${base()}/profile-binding`, {
      binding_mode: 'merged',
      source_character_id: globalEntryId,
      overrides: { identity: '覆盖身份' }
    }).expect(200);

    // 切换到 instance：只改读取口径，不删覆盖
    const switched = await put(`${base()}/profile-binding`, { binding_mode: 'instance' }).expect(200);
    expect(switched.body.data.binding_mode).toBe('instance');
    expect(switched.body.data.overrides).toEqual({ identity: '覆盖身份' });

    // 回滚恢复 merged
    const rolled = await post(`${base()}/profile-binding/rollback`).expect(200);
    expect(rolled.body.data.binding_mode).toBe('merged');
    expect(rolled.body.data.overrides).toEqual({ identity: '覆盖身份' });
    expect(rolled.body.data.previous_snapshot).toBeNull();
  });

  it('PUT rejects invalid payload (422, 与既有 ZodValidationPipe 一致)', async () => {
    // 既有 ZodValidationPipe 统一抛 422（非 400）；与 memory / characters 等端点行为一致
    await put(`${base()}/profile-binding`, { binding_mode: 'hybrid' }).expect(422);
    await put(`${base()}/profile-binding`, { unknown_key: 1 }).expect(422);
  });

  it('cross-work and foreign character return 404', async () => {
    // 作品非本人：otherWorkId 属于 authorId，但角色不属该作品 → 404
    await get(`${otherBase()}/profile`).expect(404);
    await get(`${otherBase()}/profile-diff`).expect(404);
    await put(`${otherBase()}/profile-binding`, { binding_mode: 'instance' }).expect(404);
    await post(`${otherBase()}/profile-binding/rollback`).expect(404);
  });
});
