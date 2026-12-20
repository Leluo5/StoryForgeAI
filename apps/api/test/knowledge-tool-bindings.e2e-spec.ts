// 接口契约 §5.7.6 配置挂载（步 3）E2E（真实 PostgreSQL）
// 依据：docs/02-技术与架构/接口契约.md §5.7.6；知识库模块挂载 Agent 设计 §3.3 / §7.1（D29）。
// 覆盖：401 门禁、kb.* 分组与作者级绑定读写、跨作者隔离、绑定后 Job 解析、显式解绑遮蔽 legacy、
//      D29 角色 Agent 409 AGENT_NOT_BINDABLE（绑定与请求覆写两条路径）、/ai-agents 可绑定性字段。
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
  id: string;
}

interface ToolItem {
  tool_id: string;
  agent_id: string | null;
  bound_agent: { id: string } | null;
  group?: string;
}

describe('knowledge tool bindings (§5.7.6 step 3, real PostgreSQL)', () => {
  let app: INestApplication;
  let dataSource: DataSource;
  let migrationDataSource: DataSource;
  let authorA: Session;
  let authorB: Session;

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
  });

  beforeEach(async () => {
    await clearAuthTables(dataSource);
    authorA = await login(`kb-bind-a-${randomUUID()}@example.com`, 'KB Bind A');
    authorB = await login(`kb-bind-b-${randomUUID()}@example.com`, 'KB Bind B');
  });

  afterAll(async () => {
    await app.close();
    await destroyTestDatabase(migrationDataSource);
  });

  async function login(email: string, displayName: string): Promise<Session> {
    const [{ AuthorEntity }, { PasswordService }] = await Promise.all([
      import('../src/database/author.entity'),
      import('../src/auth/password.service')
    ]);
    const passwordHash = await new PasswordService().hash('correct horse');
    const author = await dataSource.getRepository(AuthorEntity).save({
      email,
      display_name: displayName,
      password_hash: passwordHash
    });
    const loginRes = await request(app.getHttpServer())
      .post('/api/v1/auth/login')
      .send({ email, password: 'correct horse' })
      .expect(200);
    const cookies = (loginRes.headers['set-cookie'] as unknown as string[]) ?? [];
    return {
      cookie: cookies.find((c) => c.startsWith('storyforge_session='))!.split(';')[0]!,
      csrf: cookies.find((c) => c.startsWith('storyforge_csrf='))!.split(';')[0]!,
      token: loginRes.body.data.csrf_token as string,
      id: author.id
    };
  }

  const get = (session: Session, url: string) =>
    request(app.getHttpServer()).get(url).set('Cookie', [session.cookie, session.csrf]);

  const post = (session: Session, url: string, body: unknown = {}) =>
    request(app.getHttpServer())
      .post(url)
      .set('Cookie', [session.cookie, session.csrf])
      .set('x-csrf-token', session.token)
      .send(body as object);

  const patch = (session: Session, url: string, body: unknown) =>
    request(app.getHttpServer())
      .patch(url)
      .set('Cookie', [session.cookie, session.csrf])
      .set('x-csrf-token', session.token)
      .send(body as object);

  async function createAgent(
    session: Session,
    name: string,
    options: { kind?: 'role_agent'; isDefault?: boolean } = {}
  ): Promise<string> {
    const res = await post(session, '/api/v1/ai-agents', {
      name,
      model_id: 'mock-default',
      ...(options.kind ? { kind: options.kind } : {}),
      ...(options.isDefault ? { is_default: true } : {})
    }).expect(201);
    return res.body.data.agent.id as string;
  }

  /** 直接落条目（不触发 M3c-3 入库作业，避免干扰库务限流断言） */
  async function insertEntry(ownerId: string): Promise<string> {
    const id = randomUUID();
    await dataSource.query(
      `INSERT INTO knowledge_entries
         (id, owner_id, library_scope, entry_type, title, title_key, original_text, content_hash, search_text)
       VALUES ($1, $2, 'global', 'setting', $3, $3, $4, $5, $4)`,
      [
        id,
        ownerId,
        `条目-${id.slice(0, 8)}`,
        '库务任务正文。',
        randomUUID().replace(/-/g, '').padEnd(64, '0').slice(0, 64)
      ]
    );
    return id;
  }

  async function toolsOf(session: Session): Promise<ToolItem[]> {
    const res = await get(session, '/api/v1/ai-tools').expect(200);
    return res.body.data.tools as ToolItem[];
  }

  it('requires login (401) for tool binding writes', async () => {
    await request(app.getHttpServer())
      .patch('/api/v1/ai-tools/kb.structure')
      .send({ agent_id: null })
      .expect(401);
  });

  it('groups kb.* tools as knowledge with no author binding by default', async () => {
    const tools = await toolsOf(authorA);
    const kbTools = tools.filter((t) => t.tool_id.startsWith('kb.'));
    // 步 4 补齐 kb.link_suggest / kb.consistency_check：知识库工具共 5 个
    expect(kbTools).toHaveLength(5);
    for (const tool of kbTools) {
      expect(tool.group).toBe('knowledge');
      expect(tool.agent_id).toBeNull();
      expect(tool.bound_agent).toBeNull();
    }
    expect(tools.find((t) => t.tool_id === 'continue')?.group).toBe('writing');
  });

  it('binds a kb tool per author and the created job uses that agent', async () => {
    const agentId = await createAgent(authorA, '库务执行者');

    const updated = await patch(authorA, '/api/v1/ai-tools/kb.structure', { agent_id: agentId }).expect(200);
    expect(updated.body.data.tool).toMatchObject({
      tool_id: 'kb.structure',
      agent_id: agentId,
      bound_agent: { id: agentId },
      group: 'knowledge'
    });

    const toolsA = await toolsOf(authorA);
    expect(toolsA.find((t) => t.tool_id === 'kb.structure')?.agent_id).toBe(agentId);

    // 作者 B 不受影响（作者级隔离）
    const toolsB = await toolsOf(authorB);
    expect(toolsB.find((t) => t.tool_id === 'kb.structure')?.agent_id).toBeNull();

    // legacy 全局字段不被作者级绑定改写
    const legacy = await dataSource.query<{ agent_id: string | null }[]>(
      "SELECT agent_id FROM ai_tools WHERE tool_id = 'kb.structure'"
    );
    expect(legacy[0]?.agent_id).toBeNull();

    const entryId = await insertEntry(authorA.id);
    const created = await post(authorA, '/api/v1/knowledge/jobs', {
      kind: 'kb.structure',
      entry_id: entryId
    }).expect(202);
    expect(created.body.data.agent_id).toBe(agentId);
  });

  it('treats agent_id=null as an explicit unbind that shadows the legacy global binding', async () => {
    const defaultAgentId = await createAgent(authorA, '默认执行者', { isDefault: true });
    const agentId = await createAgent(authorA, '库务执行者');
    await patch(authorA, '/api/v1/ai-tools/kb.auto_tag', { agent_id: agentId }).expect(200);

    await patch(authorA, '/api/v1/ai-tools/kb.auto_tag', { agent_id: null }).expect(200);
    const afterUnbind = await toolsOf(authorA);
    expect(afterUnbind.find((t) => t.tool_id === 'kb.auto_tag')?.agent_id).toBeNull();

    // 解绑后新任务回落系统默认 Agent
    const entryId = await insertEntry(authorA.id);
    const created = await post(authorA, '/api/v1/knowledge/jobs', {
      kind: 'kb.auto_tag',
      entry_id: entryId
    }).expect(202);
    expect(created.body.data.agent_id).toBe(defaultAgentId);
  });

  it('rejects role_agent as a kb tool executor (409 AGENT_NOT_BINDABLE, D29)', async () => {
    const roleAgentId = await createAgent(authorA, '角色 Agent', { kind: 'role_agent' });

    const bindError = await patch(authorA, '/api/v1/ai-tools/kb.structure', { agent_id: roleAgentId }).expect(409);
    expect(bindError.body.error.details).toMatchObject({
      subcode: 'AGENT_NOT_BINDABLE',
      tool_id: 'kb.structure',
      agent_id: roleAgentId
    });

    const agents = await get(authorA, '/api/v1/ai-agents').expect(200);
    const listed = (agents.body.data.agents as Array<{ id: string; knowledge_tool_bindable?: boolean }>).find(
      (a) => a.id === roleAgentId
    );
    expect(listed?.knowledge_tool_bindable).toBe(false);

    // 请求覆写同样被拒（D29 独立于绑定）
    const entryId = await insertEntry(authorA.id);
    const jobError = await post(authorA, '/api/v1/knowledge/jobs', {
      kind: 'kb.type_detect',
      entry_id: entryId,
      agent_id: roleAgentId
    }).expect(409);
    expect(jobError.body.error.details).toMatchObject({ subcode: 'AGENT_NOT_BINDABLE', agent_id: roleAgentId });
  });
});
