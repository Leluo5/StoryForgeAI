import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { clearAuthTables, destroyTestDatabase, testDatabaseUrl } from './test-database';

const databaseUrl = testDatabaseUrl();
process.env.NODE_ENV = 'test';
process.env.DATABASE_URL = databaseUrl;

// RA-3 / RA-4 集成 e2e（T08，真实 PostgreSQL，门禁 G4）
// 真源：任务规划 T08；技术方案 §2/§3。
// 覆盖：提升 A → 出场建档 B → 档案绑定 → 合并视图 → 关系时序 → cast 的完整链路；
//       跨作品 404；开关关闭时写端点 404 / 读端点不受影响且数据保留。
const OVERRIDES = {
  identity: '青云城少年',
  personality: ['隐忍', '护短', '谨慎'],
  background:
    '青云城出身的少年，父母早亡，由师父抚养长大。性格隐忍而护短，行事谨慎，擅长在乱世中保全身边的人；为寻找失散的妹妹，他一路北上，逐渐卷入宗门与朝廷的纷争。他随身带着一枚旧玉佩，那是妹妹唯一的信物，也是他在漫长旅途中坚持下去的理由。'
};

describe('RA-3 / RA-4 integration (real PostgreSQL)', () => {
  let app: INestApplication;
  let dataSource: DataSource;
  let migrationDataSource: DataSource;
  let session: { cookie: string; csrf: string; token: string };
  let authorId: string;
  let workId: string;
  let chapterId: string;
  let otherWorkId: string;
  let otherChapterId: string;
  let typeId: string;
  let originalBindingFlag: boolean;
  let originalTemporalFlag: boolean;

  beforeAll(async () => {
    const [{ AppModule }, { configureApp }, { createDataSource }, { env }] = await Promise.all([
      import('../src/app.module'),
      import('../src/app.setup'),
      import('../src/database/data-source'),
      import('../src/config/env')
    ]);
    originalBindingFlag = env.CHARACTER_BINDING_V2;
    originalTemporalFlag = env.CHARACTER_TEMPORAL_RELATIONS;
    env.CHARACTER_BINDING_V2 = true;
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
  }, 180_000);

  beforeEach(async () => {
    await clearAuthTables(dataSource);
    const { env } = await import('../src/config/env');
    env.CHARACTER_BINDING_V2 = true;
    env.CHARACTER_TEMPORAL_RELATIONS = true;
    await bootstrap();
  }, 180_000);

  afterAll(async () => {
    const { env } = await import('../src/config/env');
    env.CHARACTER_BINDING_V2 = originalBindingFlag;
    env.CHARACTER_TEMPORAL_RELATIONS = originalTemporalFlag;
    await app.close();
    await destroyTestDatabase(migrationDataSource);
  });

  async function bootstrap(): Promise<void> {
    const [{ AuthorEntity }, { PasswordService }, { WorkService }, { ChapterEntity }] =
      await Promise.all([
        import('../src/database/author.entity'),
        import('../src/auth/password.service'),
        import('../src/writing/work.service'),
        import('../src/database/chapter.entity')
      ]);
    const passwordHash = await new PasswordService().hash('correct horse');
    const author = await dataSource.getRepository(AuthorEntity).save({
      email: `ra34-${randomUUID()}@example.com`,
      display_name: 'RA34 Author',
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
    const created = await workService.create(authorId, { title: '集成作品', description: '' });
    workId = created.work.id;
    chapterId = created.first_chapter_id;
    await dataSource.getRepository(ChapterEntity).update({ id: chapterId }, { position: 5 });

    const other = await workService.create(authorId, { title: '另一作品', description: '' });
    otherWorkId = other.work.id;
    otherChapterId = other.first_chapter_id;

    const typeResponse = await post(`/api/v1/works/${workId}/character-relation-types`, {
      code: 'integration_close_friend',
      label: '挚友',
      group_key: 'emotion',
      group_label: '情感',
      directed: false
    }).expect(201);
    typeId = typeResponse.body.data.id as string;
  }

  const get = (url: string) =>
    request(app.getHttpServer()).get(url).set('Cookie', [session.cookie, session.csrf]);
  const post = (url: string, body: unknown = {}) =>
    request(app.getHttpServer())
      .post(url)
      .set('Cookie', [session.cookie, session.csrf])
      .set('x-csrf-token', session.token)
      .send(body as object);
  const put = (url: string, body: unknown = {}) =>
    request(app.getHttpServer())
      .put(url)
      .set('Cookie', [session.cookie, session.csrf])
      .set('x-csrf-token', session.token)
      .send(body as object);

  async function createNovel(): Promise<string> {
    const { KnowledgeEntryEntity } = await import('../src/database/knowledge-entry.entity');
    const { hashContent, normalizeTitleKey } = await import('../src/knowledge/knowledge.service');
    const repo = dataSource.getRepository(KnowledgeEntryEntity);
    const id = randomUUID();
    await repo.save(
      repo.create({
        id,
        owner_id: authorId,
        library_scope: 'global',
        work_id: null,
        entry_type: 'novel',
        type_source: 'manual',
        type_confidence: null,
        title: '集成小说',
        title_key: normalizeTitleKey('集成小说'),
        original_text: '小说原文',
        content_hash: hashContent(`novel-${id}`),
        search_text: '',
        structured: {
          characters: [{ name: '林远', description: '青云城少年', relationships: ['苏清：青梅竹马'] }],
          plot_lines: [],
          narrative_style: [],
          world_setting: ''
        },
        structure_status: 'ready',
        origin: 'manual',
        version: 1,
        deleted_at: null
      })
    );
    return id;
  }

  async function promote(): Promise<string> {
    const novelId = await createNovel();
    const promoted = await post(`/api/v1/knowledge/novels/${novelId}/characters/promote`, {
      name: '林远',
      overrides: OVERRIDES,
      confirm: true
    }).expect(200);
    return promoted.body.data.character_id as string;
  }

  async function createAppearanceCharacter(
    name: string,
    source: 'manual' | 'roleMark' | 'anchor',
    confidence?: number
  ): Promise<string> {
    const created = await post(`/api/v1/works/${workId}/characters/appearances`, {
      name,
      source,
      chapter_id: chapterId,
      ...(confidence !== undefined ? { confidence } : {})
    }).expect(200);
    return created.body.data.character_id as string;
  }

  it('runs promote → appearance → binding → relation → cast end to end', async () => {
    const archiveId = await promote();
    const linYuanId = await createAppearanceCharacter('林远', 'roleMark');
    const suQingId = await createAppearanceCharacter('苏清', 'anchor', 0.6);

    // 档案绑定：作品角色读全局档案 + 覆盖
    await put(`/api/v1/works/${workId}/characters/${linYuanId}/profile-binding`, {
      binding_mode: 'merged',
      source_character_id: archiveId,
      overrides: { identity: '作品覆盖身份' }
    }).expect(200);

    const profile = await get(`/api/v1/works/${workId}/characters/${linYuanId}/profile`).expect(200);
    expect(profile.body.data).toMatchObject({ has_binding: true, binding_mode: 'merged' });
    expect(profile.body.data.merged.name).toBe('林远');
    expect(profile.body.data.merged.identity).toBe('作品覆盖身份');
    expect(profile.body.data.merged.background).toBe(OVERRIDES.background);

    // 关系时序：首章 position=5，区间 1..当前 生效
    const relation = await post(`/api/v1/works/${workId}/characters/${linYuanId}/relations`, {
      target_id: suQingId,
      type_id: typeId,
      valid_from_position: 1
    }).expect(201);
    expect(relation.body.data.created).toBe(true);

    const chapterView = await get(
      `/api/v1/works/${workId}/characters/${linYuanId}/relations?chapterId=${chapterId}`
    ).expect(200);
    expect(chapterView.body.data).toHaveLength(1);
    expect(chapterView.body.data[0].target_id).toBe(suQingId);

    // 同类型区间重叠 → 409
    const conflict = await post(`/api/v1/works/${workId}/characters/${linYuanId}/relations`, {
      target_id: suQingId,
      type_id: typeId,
      valid_from_position: 3,
      valid_to_position: 8
    }).expect(409);
    expect(conflict.body.error.details.code).toBe('RELATION_RANGE_OVERLAP');

    // cast：roleMark 置信度 1 排在 anchor 0.6 之前
    const cast = await get(`/api/v1/works/${workId}/chapters/${chapterId}/cast`).expect(200);
    expect(cast.body.data.entries.map((entry: { character_id: string }) => entry.character_id)).toEqual([
      linYuanId,
      suQingId
    ]);
    expect(cast.body.data.entries[0].source).toBe('roleMark');
    expect(cast.body.data.entries[1].source).toBe('anchor');
  });

  it('returns 404 for cross-work access across all RA-3/RA-4 endpoints', async () => {
    const archiveId = await promote();
    const linYuanId = await createAppearanceCharacter('林远', 'manual');
    await put(`/api/v1/works/${workId}/characters/${linYuanId}/profile-binding`, {
      binding_mode: 'merged',
      source_character_id: archiveId
    }).expect(200);

    await get(`/api/v1/works/${otherWorkId}/characters/${linYuanId}/profile`).expect(404);
    await get(`/api/v1/works/${otherWorkId}/characters/${linYuanId}/profile-diff`).expect(404);
    await put(`/api/v1/works/${otherWorkId}/characters/${linYuanId}/profile-binding`, {
      binding_mode: 'instance'
    }).expect(404);
    await get(`/api/v1/works/${otherWorkId}/characters/${linYuanId}/relations`).expect(404);
    await get(`/api/v1/works/${otherWorkId}/chapters/${otherChapterId}/cast`).expect(200);
    // 章节属于另一作品时，用本作品章节 id 访问另一作品 → 404
    await get(`/api/v1/works/${otherWorkId}/chapters/${chapterId}/cast`).expect(404);
    await post(`/api/v1/works/${otherWorkId}/characters/${linYuanId}/relations`, {
      target_id: randomUUID(),
      type_id: typeId
    }).expect(404);
  });

  it('keeps reads available and data intact when switches are off', async () => {
    const archiveId = await promote();
    const linYuanId = await createAppearanceCharacter('林远', 'roleMark');
    const suQingId = await createAppearanceCharacter('苏清', 'manual');
    await put(`/api/v1/works/${workId}/characters/${linYuanId}/profile-binding`, {
      binding_mode: 'merged',
      source_character_id: archiveId,
      overrides: { identity: '作品覆盖身份' }
    }).expect(200);
    await post(`/api/v1/works/${workId}/characters/${linYuanId}/relations`, {
      target_id: suQingId,
      type_id: typeId,
      valid_from_position: 1
    }).expect(201);

    const { env } = await import('../src/config/env');
    env.CHARACTER_BINDING_V2 = false;
    env.CHARACTER_TEMPORAL_RELATIONS = false;
    try {
      // 写端点 404
      await put(`/api/v1/works/${workId}/characters/${linYuanId}/profile-binding`, {
        binding_mode: 'instance'
      }).expect(404);
      // 读端点不受影响
      await get(`/api/v1/works/${workId}/characters/${linYuanId}/profile`).expect(200);
      await get(`/api/v1/works/${workId}/characters/${linYuanId}/profile-diff`).expect(200);
      // 关系查询忽略区间：带 chapterId 也返回全书视图
      const relations = await get(
        `/api/v1/works/${workId}/characters/${linYuanId}/relations?chapterId=${chapterId}`
      ).expect(200);
      expect(relations.body.data).toHaveLength(1);
      // cast 读取保持可用
      await get(`/api/v1/works/${workId}/chapters/${chapterId}/cast`).expect(200);
    } finally {
      env.CHARACTER_BINDING_V2 = true;
      env.CHARACTER_TEMPORAL_RELATIONS = true;
    }

    // 数据保留：绑定 / 关系 / 出场均未被开关关闭清理
    const { WorkCharacterBindingEntity } = await import('../src/database/work-character-binding.entity');
    const { CharacterRelationEntity } = await import('../src/database/character-relation.entity');
    const { ChapterCharacterAppearanceEntity } = await import('../src/database/chapter-character-appearance.entity');
    expect(
      await dataSource.getRepository(WorkCharacterBindingEntity).countBy({ work_id: workId })
    ).toBe(1);
    expect(
      await dataSource.getRepository(CharacterRelationEntity).countBy({ work_id: workId })
    ).toBe(1);
    expect(
      await dataSource
        .getRepository(ChapterCharacterAppearanceEntity)
        .countBy({ work_id: workId, chapter_id: chapterId })
    ).toBe(2);
  });

  it('rejects unauthenticated access to RA-3/RA-4 endpoints with 401', async () => {
    const characterId = randomUUID();
    await request(app.getHttpServer())
      .get(`/api/v1/works/${workId}/characters/${characterId}/profile`)
      .expect(401);
    await request(app.getHttpServer())
      .get(`/api/v1/works/${workId}/chapters/${chapterId}/cast`)
      .expect(401);
    await request(app.getHttpServer())
      .post(`/api/v1/works/${workId}/characters/${characterId}/relations`)
      .send({})
      .expect(401);
  });
});
