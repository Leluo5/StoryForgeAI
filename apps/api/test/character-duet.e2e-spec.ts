import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { clearAuthTables, destroyTestDatabase, testDatabaseUrl } from './test-database';

const databaseUrl = testDatabaseUrl();
process.env.NODE_ENV = 'test';
process.env.DATABASE_URL = databaseUrl;

// RA-5 T09 同场编排 e2e（真实 PostgreSQL）
// 真源：技术方案 §4.2/§4.4/§4.5、任务规划 T09、门禁 G5
// 覆盖：未登录 401；开关关闭两端点 404；第三人 / 单人 / 同一角色 400；
// 建组成功（graph_version 与两条任务一致、无 context 字段、结果按 characterId 标注）；
// 两任务互不串记忆与卡片；关系只带当前章节生效边；跨作品 404。
describe('character duet runtime (RA-5 T09, real PostgreSQL)', () => {
  let app: INestApplication;
  let dataSource: DataSource;
  let migrationDataSource: DataSource;
  let session: { cookie: string; csrf: string; token: string };
  let authorId: string;
  let workId: string;
  let chapterId: string;
  let otherWorkId: string;
  let otherChapterId: string;
  let characterA: string;
  let characterB: string;
  let characterC: string;
  let characterE: string;
  let otherCharacter: string;
  let typeId: string;
  let eventAId: string;
  let eventBId: string;
  let effectiveRelationId: string;
  let futureRelationId: string;
  let originalFlags: { duet: boolean; memory: boolean; temporal: boolean };

  beforeAll(async () => {
    const [{ AppModule }, { configureApp }, { createDataSource }, { env }] = await Promise.all([
      import('../src/app.module'),
      import('../src/app.setup'),
      import('../src/database/data-source'),
      import('../src/config/env')
    ]);
    // isolate: false 单进程共享 env 模块：保存/恢复开关，避免泄漏到其他测试文件
    originalFlags = {
      duet: env.CHARACTER_DUET,
      memory: env.CHARACTER_MEMORY,
      temporal: env.CHARACTER_TEMPORAL_RELATIONS
    };
    env.CHARACTER_DUET = true;
    env.CHARACTER_MEMORY = true;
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
    env.CHARACTER_DUET = true;
    env.CHARACTER_MEMORY = true;
    env.CHARACTER_TEMPORAL_RELATIONS = true;
    await bootstrap();
  });

  afterAll(async () => {
    const { env } = await import('../src/config/env');
    env.CHARACTER_DUET = originalFlags.duet;
    env.CHARACTER_MEMORY = originalFlags.memory;
    env.CHARACTER_TEMPORAL_RELATIONS = originalFlags.temporal;
    await app.close();
    await destroyTestDatabase(migrationDataSource);
  });

  async function bootstrap(): Promise<void> {
    const [
      { AuthorEntity },
      { PasswordService },
      { WorkService },
      { ChapterEntity },
      { CharacterEntity },
      { CharacterMemoryEventEntity }
    ] = await Promise.all([
      import('../src/database/author.entity'),
      import('../src/auth/password.service'),
      import('../src/writing/work.service'),
      import('../src/database/chapter.entity'),
      import('../src/database/character.entity'),
      import('../src/database/character-memory-event.entity')
    ]);

    const passwordHash = await new PasswordService().hash('correct horse');
    const author = await dataSource.getRepository(AuthorEntity).save({
      email: `duet-${randomUUID()}@example.com`,
      display_name: 'Duet Author',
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
    const created = await workService.create(authorId, { title: '同场作品', description: '' });
    workId = created.work.id;
    chapterId = created.first_chapter_id;
    // 固定当前章节 position=2：区间从第 5 章起的关系不属于当前章节生效边
    await dataSource.getRepository(ChapterEntity).update({ id: chapterId }, { position: 2 });

    const other = await workService.create(authorId, { title: '另一作品', description: '' });
    otherWorkId = other.work.id;
    otherChapterId = other.first_chapter_id;

    const charRepo = dataSource.getRepository(CharacterEntity);
    const createCharacter = async (name: string, targetWorkId: string): Promise<string> => {
      const saved = await charRepo.save(
        charRepo.create({
          id: randomUUID(),
          work_id: targetWorkId,
          name,
          name_key: name,
          personality: `${name}的性格`,
          experience: '',
          attributes: [],
          status: 'active',
          origin: 'manual',
          version: 1
        })
      );
      return saved.id;
    };
    characterA = await createCharacter('林砚', workId);
    characterB = await createCharacter('沈昭', workId);
    characterC = await createCharacter('旁观者', workId);
    characterE = await createCharacter('归档者', workId);
    otherCharacter = await createCharacter('外作品角色', otherWorkId);
    await charRepo.update(
      { id: characterE },
      { status: 'archived', archived_at: new Date(), archived_by: authorId }
    );

    // 记忆事件：两角色各一条，用于断言两条任务不串记忆
    const memoryRepo = dataSource.getRepository(CharacterMemoryEventEntity);
    const eventA = await memoryRepo.save(
      memoryRepo.create({
        id: randomUUID(),
        work_id: workId,
        character_id: characterA,
        chapter_id: chapterId,
        event_type: 'experience',
        summary: '林砚在雨夜救下沈昭',
        source: 'author_confirmed',
        created_by: authorId
      })
    );
    const eventB = await memoryRepo.save(
      memoryRepo.create({
        id: randomUUID(),
        work_id: workId,
        character_id: characterB,
        chapter_id: chapterId,
        event_type: 'told',
        summary: '沈昭听说林砚身负旧伤',
        source: 'author_confirmed',
        created_by: authorId
      })
    );
    eventAId = eventA.id;
    eventBId = eventB.id;

    // 关系类型：走既有端点创建，避免依赖种子
    const typeResponse = await post(`/api/v1/works/${workId}/character-relation-types`, {
      code: 'duet_test_type',
      label: '宿敌',
      group_key: 'camp',
      group_label: '阵营',
      directed: false
    }).expect(201);
    typeId = typeResponse.body.data.id as string;

    // 当前章节生效边：开篇起生效
    const effective = await post(`/api/v1/works/${workId}/characters/${characterA}/relations`, {
      target_id: characterB,
      type_id: typeId
    }).expect(201);
    effectiveRelationId = effective.body.data.id as string;

    // 第 5 章起才生效：当前章节（position=2）不应带入
    const future = await post(`/api/v1/works/${workId}/characters/${characterA}/relations`, {
      target_id: characterC,
      type_id: typeId,
      valid_from_position: 5
    }).expect(201);
    futureRelationId = future.body.data.id as string;
  }

  const get = (url: string) =>
    request(app.getHttpServer()).get(url).set('Cookie', [session.cookie, session.csrf]);
  const post = (url: string, body: unknown = {}) =>
    request(app.getHttpServer())
      .post(url)
      .set('Cookie', [session.cookie, session.csrf])
      .set('x-csrf-token', session.token)
      .send(body as object);

  const duetUrl = () => `/api/v1/works/${workId}/duet/tasks`;
  const groupUrl = (groupId: string) => `/api/v1/works/${workId}/duet/groups/${groupId}`;

  const duetBody = (characterIds: string[]) => ({
    work_id: workId,
    chapter_id: chapterId,
    character_ids: characterIds
  });

  it('rejects unauthenticated duet requests with 401', async () => {
    await request(app.getHttpServer())
      .post(duetUrl())
      .send(duetBody([characterA, characterB]))
      .expect(401);
    await request(app.getHttpServer()).get(groupUrl(randomUUID())).expect(401);
  });

  it('returns 404 on both endpoints when the duet switch is off', async () => {
    const { env } = await import('../src/config/env');
    env.CHARACTER_DUET = false;
    await post(duetUrl(), duetBody([characterA, characterB])).expect(404);
    await get(groupUrl(randomUUID())).expect(404);
    env.CHARACTER_DUET = true;
  });

  it('rejects a third character, a single character, the same character twice and a mismatched work', async () => {
    await post(duetUrl(), duetBody([characterA, characterB, characterA])).expect(400);
    await post(duetUrl(), duetBody([characterA])).expect(400);
    await post(duetUrl(), duetBody([characterA, characterA])).expect(400);
    await post(duetUrl(), {
      work_id: otherWorkId,
      chapter_id: chapterId,
      character_ids: [characterA, characterB]
    }).expect(400);
  });

  it('rejects characters outside the work, chapters outside the work and archived characters', async () => {
    await post(duetUrl(), duetBody([characterA, otherCharacter])).expect(404);
    await post(duetUrl(), {
      work_id: workId,
      chapter_id: otherChapterId,
      character_ids: [characterA, characterB]
    }).expect(404);
    await post(duetUrl(), duetBody([characterA, characterE])).expect(409);
  });

  it('creates a duet group whose graph version matches both tasks and labels each result by character', async () => {
    const response = await post(duetUrl(), duetBody([characterA, characterB])).expect(200);
    const group = response.body.data as Record<string, unknown>;
    expect(group.character_ids).toEqual([characterA, characterB]);
    expect(group.status).toBe('running');
    expect(typeof group.graph_version).toBe('string');

    const tasks = group.tasks as Array<Record<string, unknown>>;
    expect(tasks.map((task) => task.character_id)).toEqual([characterA, characterB]);
    expect(tasks.map((task) => task.character_name)).toEqual(['林砚', '沈昭']);
    expect(tasks.every((task) => task.graph_version === group.graph_version)).toBe(true);
    expect(tasks.every((task) => task.status === 'queued')).toBe(true);

    // 门禁 G5：两任务互不串记忆、互不串卡片
    expect(tasks[0]!.memory_event_ids).toEqual([eventAId]);
    expect(tasks[0]!.memory_event_ids).not.toContain(eventBId);
    expect(tasks[1]!.memory_event_ids).toEqual([eventBId]);
    expect(tasks[1]!.memory_event_ids).not.toContain(eventAId);
    expect(String(tasks[0]!.card_content)).toContain('林砚');
    expect(String(tasks[1]!.card_content)).toContain('沈昭');
    // 两张卡片各自独立生成（版本与内容均不同，不共享同一张卡）
    expect(tasks[0]!.card_version).not.toBe(tasks[1]!.card_version);
    expect(tasks[0]!.card_content).not.toBe(tasks[1]!.card_content);

    // 关系只带当前章节生效边（林砚 → 沈昭 生效；林砚 → 归档者 第 5 章起，不带入）
    const relations = tasks[0]!.relations as Array<Record<string, unknown>>;
    expect(relations.map((relation) => relation.relation_id)).toEqual([effectiveRelationId]);
    expect(relations.map((relation) => relation.relation_id)).not.toContain(futureRelationId);

    // 关联三字段写 input_summary；ai_tasks 无 context 字段
    const rows = (await dataSource.query(
      `SELECT input_summary FROM ai_tasks
        WHERE work_id = $1 AND input_summary @> $2::jsonb`,
      [workId, JSON.stringify({ duetGroupId: group.id })]
    )) as Array<{ input_summary: Record<string, unknown> }>;
    expect(rows).toHaveLength(2);
    for (const row of rows) {
      expect(row.input_summary).not.toHaveProperty('context');
      expect(row.input_summary.duetGroupId).toBe(group.id);
      expect(row.input_summary.graphVersion).toBe(group.graph_version);
    }

    // 查询端点返回同一任务组
    const detail = await get(groupUrl(String(group.id))).expect(200);
    expect((detail.body.data.tasks as unknown[]).length).toBe(2);
    expect(detail.body.data.graph_version).toBe(group.graph_version);
  });

  it('returns 404 when the group belongs to another work', async () => {
    const response = await post(duetUrl(), duetBody([characterA, characterB])).expect(200);
    const groupId = response.body.data.id as string;
    await get(`/api/v1/works/${otherWorkId}/duet/groups/${groupId}`).expect(404);
    await get(groupUrl(randomUUID())).expect(404);
  });
});
