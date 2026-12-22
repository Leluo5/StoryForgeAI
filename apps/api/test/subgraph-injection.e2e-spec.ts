import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { clearAuthTables, destroyTestDatabase, testDatabaseUrl } from './test-database';

const databaseUrl = testDatabaseUrl();
process.env.NODE_ENV = 'test';
process.env.DATABASE_URL = databaseUrl;

// M3c-7 T09 任务接入 e2e（真实 PostgreSQL）
// 真源：技术方案 §7.2/§7.3、任务规划 T08/T09、门禁 G3/G4
// 覆盖：开关开启时任务上下文写入 input_summary.subgraph 并追加 progress{subgraph_built} 事件；
// 开关关闭时任务形状与注入前一致且不写事件（D14）；无种子仍创任务并标 no_seed（D07/D08）。
describe('subgraph injection into ai task (M3c-7 T08, real PostgreSQL)', () => {
  let app: INestApplication;
  let dataSource: DataSource;
  let migrationDataSource: DataSource;
  let session: { cookie: string; csrf: string; token: string };
  let authorId: string;
  let workId: string;
  let chapterId: string;
  let focusId: string;
  let enemyId: string;
  let switchedOriginal: boolean | null = null;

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

    const { env } = await import('../src/config/env');
    switchedOriginal = env.AI_SUBGRAPH_INJECTION;
    env.AI_SUBGRAPH_INJECTION = true;
  });

  beforeEach(async () => {
    await clearAuthTables(dataSource);
    await bootstrap();
  });

  afterAll(async () => {
    if (switchedOriginal !== null) {
      const { env } = await import('../src/config/env');
      env.AI_SUBGRAPH_INJECTION = switchedOriginal;
    }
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
      email: `subgraph-inject-${randomUUID()}@example.com`,
      display_name: 'Subgraph Injection Author',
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

    // 作品与章节走接口创建（与前端同一路径；关系类型随 WorkService.create 种入）
    const workRes = await post('/api/v1/works', { title: '注入作品', description: '' }).expect(201);
    workId = workRes.body.data.work.id as string;
    const volumeRes = await post(`/api/v1/works/${workId}/volumes`, { title: '卷一' }).expect(201);
    const volumeId = volumeRes.body.data.id as string;
    const chapterRes = await post(
      `/api/v1/works/${workId}/volumes/${volumeId}/chapters`,
      { title: '第一章' }
    ).expect(201);
    chapterId = chapterRes.body.data.id as string;

    focusId = await createCharacter('沈砚', '青云宗首徒', '冷静、护短、寡言');
    enemyId = await createCharacter('裴烬', '敌国暗探', '阴鸷、多疑');
    await createRelation(focusId, enemyId, 'camp_nemesis');
  }

  async function createCharacter(name: string, identity: string, personality: string): Promise<string> {
    const { CharacterEntity } = await import('../src/database/character.entity');
    const repo = dataSource.getRepository(CharacterEntity);
    const saved = await repo.save(
      repo.create({
        id: randomUUID(),
        work_id: workId,
        name,
        name_key: name,
        identity,
        personality,
        experience: '',
        attributes: [],
        status: 'active',
        origin: 'manual',
        version: 1
      })
    );
    return saved.id;
  }

  async function createRelation(sourceId: string, targetId: string, typeCode: string): Promise<void> {
    const [{ CharacterRelationTypeEntity }, { CharacterRelationEntity }] = await Promise.all([
      import('../src/database/character-relation-type.entity'),
      import('../src/database/character-relation.entity')
    ]);
    const type = await dataSource
      .getRepository(CharacterRelationTypeEntity)
      .findOneByOrFail({ work_id: workId, code: typeCode });
    const repo = dataSource.getRepository(CharacterRelationEntity);
    await repo.save(
      repo.create({
        id: randomUUID(),
        work_id: workId,
        source_id: sourceId,
        target_id: targetId,
        type_id: type.id,
        directed: type.directed,
        pair_key: [sourceId, targetId].sort().join(':'),
        label: type.label,
        reverse_label: type.reverse_label,
        color: '#888888',
        line_style: 'solid',
        tag: type.label,
        origin: 'manual'
      })
    );
  }

  const post = (url: string, body: Record<string, unknown>) =>
    request(app.getHttpServer())
      .post(url)
      .set('Cookie', [session.cookie, session.csrf])
      .set('X-CSRF-Token', session.token)
      .send(body);

  const createTaskUrl = () => `/api/v1/works/${workId}/chapters/${chapterId}/ai-tasks`;

  async function readEvents(taskId: string) {
    const { AiTaskEventEntity } = await import('../src/database/ai-task-event.entity');
    return dataSource.getRepository(AiTaskEventEntity).findBy({ task_id: taskId });
  }

  it('写入 input_summary.subgraph 与 progress{subgraph_built} 事件（开关开启）', async () => {
    const response = await post(createTaskUrl(), {
      tool: 'continue',
      input_summary: { character_ids: [focusId] },
      idempotency_key: randomUUID()
    }).expect(201);

    const task = response.body.data.task;
    const subgraph = task.input_summary.subgraph;
    expect(subgraph).toMatchObject({
      version: 1,
      budget: 600,
      degraded: false,
      reasons: [],
      seed_ids: [focusId]
    });
    expect(subgraph.node_ids.length).toBeGreaterThan(0);
    expect(subgraph.rendered).toContain('【在场角色人设】');
    expect(subgraph.rendered).toContain('沈砚');

    const events = await readEvents(task.id);
    expect(events.map((event) => event.type)).toEqual(['queued', 'progress']);
    const progress = events.find((event) => event.type === 'progress')!;
    expect(progress.event_seq).toBe(2);
    expect(progress.payload).toMatchObject({
      kind: 'subgraph_built',
      seeds: [focusId],
      budget: 600,
      degraded: false,
      reasons: []
    });
    expect(typeof progress.payload.nodeCount).toBe('number');
    expect(typeof progress.payload.edgeCount).toBe('number');
  });

  it('推荐「加入生成」extras 同时进入子图种子（卷 F 第五部）', async () => {
    const entryId = randomUUID();
    const response = await post(createTaskUrl(), {
      tool: 'continue',
      input_summary: {
        character_ids: [focusId],
        extra_focus_ids: [enemyId],
        extra_entry_ids: [entryId]
      },
      idempotency_key: randomUUID()
    }).expect(201);

    const task = response.body.data.task;
    const subgraph = task.input_summary.subgraph;
    // 原种子在前，extras 后置；extras 参与 1 跳，关系节点入图
    expect(subgraph.seed_ids).toEqual([focusId, enemyId]);
    expect(subgraph.node_ids).toEqual(expect.arrayContaining([focusId, enemyId]));

    const events = await readEvents(task.id);
    const progress = events.find((event) => event.type === 'progress')!;
    expect(progress.payload).toMatchObject({
      kind: 'subgraph_built',
      seeds: [focusId, enemyId]
    });
  });

  it('开关关闭时任务不写 subgraph 也不写 progress 事件（D14）', async () => {
    const { env } = await import('../src/config/env');
    env.AI_SUBGRAPH_INJECTION = false;
    try {
      const response = await post(createTaskUrl(), {
        tool: 'continue',
        input_summary: { character_ids: [focusId] },
        idempotency_key: randomUUID()
      }).expect(201);

      const task = response.body.data.task;
      expect(task.input_summary).not.toHaveProperty('subgraph');
      const events = await readEvents(task.id);
      expect(events.map((event) => event.type)).toEqual(['queued']);
    } finally {
      env.AI_SUBGRAPH_INJECTION = true;
    }
  });

  it('无种子时仍创建任务并标记 no_seed（D07）', async () => {
    const response = await post(createTaskUrl(), {
      tool: 'continue',
      input_summary: {},
      idempotency_key: randomUUID()
    }).expect(201);

    const task = response.body.data.task;
    expect(task.status).toBe('queued');
    expect(task.input_summary.subgraph).toMatchObject({ rendered: '', seed_ids: [], reasons: ['no_seed'] });

    const events = await readEvents(task.id);
    const progress = events.find((event) => event.type === 'progress')!;
    expect(progress.payload).toMatchObject({ kind: 'subgraph_built', seeds: [], nodeCount: 0, edgeCount: 0, reasons: ['no_seed'] });
  });
});
