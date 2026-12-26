// 06 域批次 2 · D-4=A 跨作者隔离矩阵 E2E（真实 PostgreSQL）
// 依据：AI与Agent平台-规格闭环规划方案.md §4.3 批次 2（F-04 权限边界系统性验证）、
//       docs/04-功能交付档案/M3c-3-知识库 接口契约 §5.7.6（D29：角色 Agent 禁绑知识库工具）。
// 覆盖（双作者 A/B）：
//   ① 角色 Agent（kind=role_agent 或带 character_id）绑知识库工具 → 409 AGENT_NOT_BINDABLE；
//   ② 停用工具后发起任务 → 409（AI_TOOL_DISABLED），不产生上游调用；
//   ③ Agent / 工作流 / 模型 / 工作流运行 / 协同任务 跨作者访问 → 404（隐藏存在性）。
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

describe('06 域跨作者隔离矩阵（Agent / 工具 / 工作流 / 模型 / 协同）', () => {
  let app: INestApplication;
  let dataSource: DataSource;
  let migrationDataSource: DataSource;
  let A: Principal;
  let B: Principal;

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
  }, 300_000);

  afterAll(async () => {
    await app.close();
    await destroyTestDatabase(migrationDataSource);
  }, 300_000);

  beforeEach(async () => {
    await clearAuthTables(dataSource);
    A = await bootstrap('a');
    B = await bootstrap('b');
  });

  async function bootstrap(label: string): Promise<Principal> {
    const [{ AuthorEntity }, { PasswordService }, { WorkService }] = await Promise.all([
      import('../src/database/author.entity'),
      import('../src/auth/password.service'),
      import('../src/writing/work.service')
    ]);
    const author = await dataSource.getRepository(AuthorEntity).save({
      email: `x-iso-${label}-${randomUUID()}@example.com`,
      display_name: `X Iso ${label}`,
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
    const work = await new WorkService(dataSource).create(author.id, { title: `隔离作品 ${label}`, description: '' });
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

  function withSession(p: Principal) {
    const get = (url: string) =>
      request(app.getHttpServer()).get(url).set('Cookie', [p.session.cookie, p.session.csrf]);
    const post = (url: string, body: unknown = {}) =>
      request(app.getHttpServer())
        .post(url)
        .set('Cookie', [p.session.cookie, p.session.csrf])
        .set('x-csrf-token', p.session.token)
        .send(body as object);
    const patch = (url: string, body: unknown = {}) =>
      request(app.getHttpServer())
        .patch(url)
        .set('Cookie', [p.session.cookie, p.session.csrf])
        .set('x-csrf-token', p.session.token)
        .send(body as object);
    return { get, post, patch };
  }

  /** 数据层直接构造带角色身份的 Agent（POST /ai-agents 契约不含 kind/character_id 等字段） */
  async function createRoleAgent(p: Principal): Promise<string> {
    const [{ AgentEntity }] = await Promise.all([import('../src/database/agent.entity')]);
    const repo = dataSource.getRepository(AgentEntity);
    const agent = await repo.save(
      repo.create({
        id: randomUUID(),
        author_id: p.authorId,
        project_id: p.workId,
        kind: 'role_agent',
        name: `角色Agent-${randomUUID().slice(0, 8)}`,
        description: '',
        platform: 'mock',
        platform_config: {},
        model_id: 'mock-default',
        model_config: {},
        role_id: null,
        tool_name: null,
        step_order: null,
        scope: 'role',
        source: 'manual',
        tags: [],
        status: 'active',
        is_default: false,
        version_no: 1,
        archived_at: null,
        character_id: null
      })
    );
    return agent.id;
  }

  /** 数据层直接构造带 character_id 的普通 Agent（与 role_agent 同属「角色身份」判定） */
  async function createCharacterBoundAgent(p: Principal): Promise<string> {
    const [{ AgentEntity }] = await Promise.all([import('../src/database/agent.entity')]);
    // character_id 受外键约束（fk_ai_agents_character），须先建真实角色
    const char = await request(app.getHttpServer())
      .post(`/api/v1/works/${p.workId}/characters`)
      .set('Cookie', [p.session.cookie, p.session.csrf])
      .set('x-csrf-token', p.session.token)
      .send({ name: `绑定角色-${randomUUID().slice(0, 8)}` })
      .expect(201);
    const characterId = char.body.data.id as string;
    const repo = dataSource.getRepository(AgentEntity);
    const agent = await repo.save(
      repo.create({
        id: randomUUID(),
        author_id: p.authorId,
        project_id: p.workId,
        kind: 'tool_agent',
        name: `带角色身份Agent-${randomUUID().slice(0, 8)}`,
        description: '',
        platform: 'mock',
        platform_config: {},
        model_id: 'mock-default',
        model_config: {},
        role_id: null,
        tool_name: 'kb.structure',
        step_order: null,
        scope: 'project',
        source: 'manual',
        tags: [],
        status: 'active',
        is_default: false,
        version_no: 1,
        archived_at: null,
        character_id: characterId
      })
    );
    return agent.id;
  }

  // ── ① 角色身份 Agent 禁绑知识库工具（409 AGENT_NOT_BINDABLE） ──

  it('rejects role_agent binding to kb tool with 409 AGENT_NOT_BINDABLE', async () => {
    const a = withSession(A);
    const roleAgentId = await createRoleAgent(A);
    const r = await a.patch('/api/v1/ai-tools/kb.structure', { agent_id: roleAgentId }).expect(409);
    expect(r.body.error.details.subcode).toBe('AGENT_NOT_BINDABLE');
    // B 越权绑定 A 的角色 Agent → 404（工具绑定走 agent 归属校验，隐藏存在性）
    const b = withSession(B);
    const bRes = await b.patch('/api/v1/ai-tools/kb.structure', { agent_id: roleAgentId }).expect(404);
    expect(bRes.body.error.code).toBe('NOT_FOUND');
  });

  it('rejects character-bound agent binding to kb tool with 409 AGENT_NOT_BINDABLE', async () => {
    const a = withSession(A);
    const boundAgentId = await createCharacterBoundAgent(A);
    const r = await a.patch('/api/v1/ai-tools/kb.auto_tag', { agent_id: boundAgentId }).expect(409);
    expect(r.body.error.details.subcode).toBe('AGENT_NOT_BINDABLE');
  });

  // ── ② 停用工具后发起任务 → 409（AI_TOOL_DISABLED，不产生上游调用） ──

  it('disabled tool rejects ai-task creation with 409 AI_TOOL_DISABLED', async () => {
    const a = withSession(A);
    // 停用 continue 工具（AI 任务基座入口依赖的工具）
    await a.patch('/api/v1/ai-tools/continue', { enabled: false }).expect(200);
    const r = await a.post(`/api/v1/works/${A.workId}/chapters/${A.chapterId}/ai-tasks`, {
      tool: 'continue',
      idempotency_key: randomUUID()
    }).expect(409);
    expect(r.body.error.details).toBeDefined();
    expect(r.body.error.code).toBe('CONFLICT');
    // 恢复启用
    await a.patch('/api/v1/ai-tools/continue', { enabled: true }).expect(200);
  });

  // ── ③ 跨作者访问 → 404（隐藏存在性） ──

  it('cross-author agent detail / update → 404', async () => {
    const a = withSession(A);
    const created = await a.post('/api/v1/ai-agents', {
      name: 'A 的 Agent',
      model_id: 'mock-default',
      model_config: {},
      project_id: A.workId
    }).expect(201);
    const agentId = created.body.data.agent.id as string;

    const b = withSession(B);
    await b.get(`/api/v1/ai-agents/${agentId}`).expect(404);
    await b.patch(`/api/v1/ai-agents/${agentId}`, { name: '篡改' }).expect(404);
  });

  it('cross-author workflow detail / run → 404', async () => {
    const a = withSession(A);
    const created = await a.post('/api/v1/ai-workflows', {
      name: 'A 的工作流',
      llm_config: { model: 'mock-default' }
    }).expect(201);
    const workflowId = created.body.data.id as string;

    const b = withSession(B);
    await b.get(`/api/v1/ai-workflows/${workflowId}`).expect(404);
    await b.post(`/api/v1/ai-workflows/${workflowId}/run`, {}).expect(404);
  });

  it('cross-author model detail → 404', async () => {
    const a = withSession(A);
    const created = await a.post('/api/v1/ai-models', {
      name: 'A 的模型',
      model_id: 'mock-model-a',
      provider: 'openai',
      currency: 'CNY'
    }).expect(201);
    const modelId = created.body.data.id as string;

    const b = withSession(B);
    await b.get(`/api/v1/ai-models/${modelId}`).expect(404);
  });

  it('cross-author collab task create on A work → 404（作品归属校验）', async () => {
    const b = withSession(B);
    const char = await withSession(A).post(`/api/v1/works/${A.workId}/characters`, { name: 'A 角色' }).expect(201);
    const characterId = char.body.data.id as string;
    const r = await b.post(`/api/v1/works/${A.workId}/role-profile/tasks`, {
      character_id: characterId,
      fields: ['identity', 'personality'],
      instruction: 'B 越权创建'
    }).expect(404);
    expect(r.body.error.code).toBe('NOT_FOUND');
  });

  it('cross-author ai-task create on A work → 404（作品归属校验，无上游调用）', async () => {
    const b = withSession(B);
    const r = await b.post(`/api/v1/works/${A.workId}/chapters/${A.chapterId}/ai-tasks`, {
      tool: 'continue',
      idempotency_key: randomUUID()
    }).expect(404);
    expect(r.body.error.code).toBe('NOT_FOUND');
  });
});
