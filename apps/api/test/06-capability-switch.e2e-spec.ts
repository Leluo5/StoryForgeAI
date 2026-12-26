// 06 域批次 2 · D-4=A 能力开关关闭态 E2E（真实 PostgreSQL）
// 依据：docs/07-上线与运维/灰度放量计划-2026-12-20.md（批次 4 敏感键归属）、
//       AI与Agent平台-规格闭环规划方案.md §4.3 批次 2 出口判据 G-2。
// 覆盖：① 4 个能力键（AI_GENERATION / COLLAB_AGENT / AI_WORKFLOW_RUN / ARKCLAW）
//       在关闭态（env 默认关、运行态判定关闭）下各入口返回 404 `XXX_DISABLED`，
//       不产生任何真实模型调用与外部平台调用；
//      ② AI_GENERATION 由 env 打开后 create 恢复 201，门禁不阻塞正常链路。
// 说明：4 键均不进敏感名单（RUNTIME_FLAG_SENSITIVE_KEYS），无需到期/reason 约束。
import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { clearAuthTables, destroyTestDatabase, testDatabaseUrl } from './test-database';

const databaseUrl = testDatabaseUrl();
process.env.NODE_ENV = 'test';
process.env.DATABASE_URL = databaseUrl;

interface Session {
  cookie: string;
  csrf: string;
  token: string;
}
interface Principal {
  session: Session;
  authorId: string;
  workId: string;
  chapterId: string;
}

describe('06 域能力开关关闭态（AI_GENERATION / COLLAB_AGENT / AI_WORKFLOW_RUN / ARKCLAW）', () => {
  let app: INestApplication;
  let dataSource: DataSource;
  let migrationDataSource: DataSource;
  let P: Principal;
  let savedEnv: {
    RUNTIME_FLAGS_ENABLED: boolean;
    AI_GENERATION: boolean;
    COLLAB_AGENT: boolean;
    AI_WORKFLOW_RUN: boolean;
    ARKCLAW: boolean;
  };

  beforeAll(async () => {
    const [{ AppModule }, { configureApp }, { createDataSource }, { env }] = await Promise.all([
      import('../src/app.module'),
      import('../src/app.setup'),
      import('../src/database/data-source'),
      import('../src/config/env')
    ]);
    savedEnv = {
      RUNTIME_FLAGS_ENABLED: env.RUNTIME_FLAGS_ENABLED,
      AI_GENERATION: env.AI_GENERATION,
      COLLAB_AGENT: env.COLLAB_AGENT,
      AI_WORKFLOW_RUN: env.AI_WORKFLOW_RUN,
      ARKCLAW: env.ARKCLAW
    };

    migrationDataSource = createDataSource(databaseUrl);
    if (!migrationDataSource.isInitialized) await migrationDataSource.initialize();
    await migrationDataSource.runMigrations();
    await clearAuthTables(migrationDataSource);

    const module = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = module.createNestApplication();
    configureApp(app);
    await app.init();
    dataSource = module.get(DataSource);
  }, 300_000);

  afterAll(async () => {
    const { env } = await import('../src/config/env');
    env.RUNTIME_FLAGS_ENABLED = savedEnv.RUNTIME_FLAGS_ENABLED;
    env.AI_GENERATION = savedEnv.AI_GENERATION;
    env.COLLAB_AGENT = savedEnv.COLLAB_AGENT;
    env.AI_WORKFLOW_RUN = savedEnv.AI_WORKFLOW_RUN;
    env.ARKCLAW = savedEnv.ARKCLAW;
    await app.close();
    await destroyTestDatabase(migrationDataSource);
  }, 300_000);

  beforeEach(async () => {
    const { env } = await import('../src/config/env');
    // RUNTIME_FLAGS_ENABLED=false：按 env 判定，库内运行态行不参与（回归门槛口径）
    env.RUNTIME_FLAGS_ENABLED = false;
    env.AI_GENERATION = false;
    env.COLLAB_AGENT = false;
    env.AI_WORKFLOW_RUN = false;
    env.ARKCLAW = false;
    await clearAuthTables(dataSource);
    P = await bootstrap();
  });

  async function bootstrap(): Promise<Principal> {
    const [{ AuthorEntity }, { PasswordService }, { WorkService }] = await Promise.all([
      import('../src/database/author.entity'),
      import('../src/auth/password.service'),
      import('../src/writing/work.service')
    ]);
    const author = await dataSource.getRepository(AuthorEntity).save({
      email: `cap-switch-${randomUUID()}@example.com`,
      display_name: 'Cap Switch',
      password_hash: await new PasswordService().hash('correct horse')
    });
    const login = await request(app.getHttpServer())
      .post('/api/v1/auth/login')
      .send({ email: author.email, password: 'correct horse' })
      .expect(200);
    const cookies = (login.headers['set-cookie'] as unknown as string[]) ?? [];
    const session: Session = {
      cookie: cookies.find((c) => c.startsWith('storyforge_session='))!.split(';')[0]!,
      csrf: cookies.find((c) => c.startsWith('storyforge_csrf='))!.split(';')[0]!,
      token: login.body.data.csrf_token as string
    };
    const work = await new WorkService(dataSource).create(author.id, { title: '能力开关作品', description: '' });
    const workId = work.work.id;
    const volume = await request(app.getHttpServer())
      .post(`/api/v1/works/${workId}/volumes`)
      .set('Cookie', [session.cookie, session.csrf])
      .set('x-csrf-token', session.token)
      .send({ title: '卷一' })
      .expect(201);
    const volumeId = volume.body.data.id as string;
    const chapter = await request(app.getHttpServer())
      .post(`/api/v1/works/${workId}/volumes/${volumeId}/chapters`)
      .set('Cookie', [session.cookie, session.csrf])
      .set('x-csrf-token', session.token)
      .send({ title: '第一章' })
      .expect(201);
    return { session, authorId: author.id, workId, chapterId: chapter.body.data.id as string };
  }

  const get = (url: string) =>
    request(app.getHttpServer()).get(url).set('Cookie', [P.session.cookie, P.session.csrf]);
  const post = (url: string, body: unknown = {}) =>
    request(app.getHttpServer())
      .post(url)
      .set('Cookie', [P.session.cookie, P.session.csrf])
      .set('x-csrf-token', P.session.token)
      .send(body as object);

  // ── 4 键关闭态：404 + 精确 code ──

  it('AI_GENERATION off → create ai-task 404 AI_GENERATION_DISABLED', async () => {
    const r = await post(`/api/v1/works/${P.workId}/chapters/${P.chapterId}/ai-tasks`, {
      tool: 'continue',
      idempotency_key: randomUUID()
    }).expect(404);
    expect(r.body.error.code).toBe('NOT_FOUND');
    expect(r.body.error.details.code).toBe('AI_GENERATION_DISABLED');
  });

  it('AI_GENERATION off → retry 404 AI_GENERATION_DISABLED', async () => {
    const r = await post(`/api/v1/works/${P.workId}/ai-tasks/${randomUUID()}/retry`, {}).expect(404);
    expect(r.body.error.details.code).toBe('AI_GENERATION_DISABLED');
  });

  it('AI_GENERATION off → 读接口不加门禁（列表仍 200）', async () => {
    const r = await get(`/api/v1/works/${P.workId}/chapters/${P.chapterId}/ai-tasks`).expect(200);
    expect(r.body.data.total).toBe(0);
  });

  it('COLLAB_AGENT off → create role-profile task 404 COLLAB_AGENT_DISABLED', async () => {
    const char = await post(`/api/v1/works/${P.workId}/characters`, { name: '角色甲' }).expect(201);
    const characterId = char.body.data.id as string;
    const r = await post(`/api/v1/works/${P.workId}/role-profile/tasks`, {
      character_id: characterId,
      fields: ['identity', 'personality'],
      instruction: '补齐角色资料'
    }).expect(404);
    expect(r.body.error.code).toBe('NOT_FOUND');
    expect(r.body.error.details.code).toBe('COLLAB_AGENT_DISABLED');
  });

  it('AI_WORKFLOW_RUN off → run workflow 404 AI_WORKFLOW_RUN_DISABLED', async () => {
    const wf = await post('/api/v1/ai-workflows', {
      name: '运行门禁工作流',
      llm_config: { model: 'mock-default' }
    }).expect(201);
    const workflowId = wf.body.data.id as string;
    const r = await post(`/api/v1/ai-workflows/${workflowId}/run`, {}).expect(404);
    expect(r.body.error.code).toBe('NOT_FOUND');
    expect(r.body.error.details.code).toBe('AI_WORKFLOW_RUN_DISABLED');
  });

  it('ARKCLAW off → chat 404 ARKCLAW_DISABLED', async () => {
    const r = await post('/api/v1/arkclaw/chat', { message: '你好' }).expect(404);
    expect(r.body.error.code).toBe('NOT_FOUND');
    expect(r.body.error.details.code).toBe('ARKCLAW_DISABLED');
  });

  // ── 打开态：门禁放行，正常链路不受影响 ──

  it('AI_GENERATION on (env) → create 201 且任务入队，证明门禁只挡关闭态', async () => {
    const { env } = await import('../src/config/env');
    env.AI_GENERATION = true;
    const r = await post(`/api/v1/works/${P.workId}/chapters/${P.chapterId}/ai-tasks`, {
      tool: 'continue',
      idempotency_key: randomUUID()
    }).expect(201);
    expect(r.body.data.task.status).toBe('queued');
  });
});
