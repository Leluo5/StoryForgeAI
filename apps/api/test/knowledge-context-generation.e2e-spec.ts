// 章节生成接入 ContextPort E2E（P0-3；真实 PostgreSQL + 真实 DI 装配）
// 依据：接口契约 §5.7.1、docs/01-产品与设计/ContextPort服务端自调机制.md §十二
// 覆盖：
// - KNOWLEDGE_INJECTION 开启：AiTaskProcessor 进程内调 KnowledgeContextService.resolveForGeneration，
//   参考素材映射进 Prompt、结果回写 input_summary.knowledge_injection；
// - 关闭：不调 ContextPort、不查知识库表，沿用前端快照（与改造前一致）；
// - 429 作者级限流：连续请求触发 429（含 Retry-After），窗口滚动后恢复。
import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { Test, type TestingModule } from '@nestjs/testing';
import type { Job } from 'bullmq';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { clearAuthTables, destroyTestDatabase, testDatabaseUrl } from './test-database';

const databaseUrl = testDatabaseUrl();
process.env.NODE_ENV = 'test';
process.env.DATABASE_URL = databaseUrl;

describe('chapter generation over ContextPort (P0-3, real PostgreSQL)', () => {
  let app: INestApplication;
  let module: TestingModule;
  let dataSource: DataSource;
  let migrationDataSource: DataSource;
  let session: { cookie: string; csrf: string; token: string };
  let authorId: string;
  let workId: string;
  let chapterId: string;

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

    module = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = module.createNestApplication();
    configureApp(app);
    await app.init();
    dataSource = module.get(DataSource);
  });

  beforeEach(async () => {
    vi.restoreAllMocks();
    await clearAuthTables(dataSource);
    await bootstrap();
  });

  afterAll(async () => {
    await app.close();
    await destroyTestDatabase(migrationDataSource);
  });

  async function login(): Promise<{ cookie: string; csrf: string; token: string; id: string }> {
    const [{ AuthorEntity }, { PasswordService }] = await Promise.all([
      import('../src/database/author.entity'),
      import('../src/auth/password.service')
    ]);
    const email = `context-gen-${randomUUID()}@example.com`;
    const passwordHash = await new PasswordService().hash('correct horse');
    const author = await dataSource.getRepository(AuthorEntity).save({
      email,
      display_name: 'Context Gen Author',
      password_hash: passwordHash
    });
    const login = await request(app.getHttpServer())
      .post('/api/v1/auth/login')
      .send({ email, password: 'correct horse' })
      .expect(200);
    const cookies = (login.headers['set-cookie'] as unknown as string[]) ?? [];
    return {
      cookie: cookies.find((c) => c.startsWith('storyforge_session='))!.split(';')[0]!,
      csrf: cookies.find((c) => c.startsWith('storyforge_csrf='))!.split(';')[0]!,
      token: login.body.data.csrf_token as string,
      id: author.id
    };
  }

  const post = (url: string, body: unknown) =>
    request(app.getHttpServer())
      .post(url)
      .set('Cookie', [session.cookie, session.csrf])
      .set('x-csrf-token', session.token)
      .send(body as object);

  async function bootstrap(): Promise<void> {
    const logged = await login();
    session = { cookie: logged.cookie, csrf: logged.csrf, token: logged.token };
    authorId = logged.id;
    const work = await post('/api/v1/works', { title: '上下文生成作品', description: '' }).expect(201);
    workId = work.body.data.work.id as string;
    const volume = await post(`/api/v1/works/${workId}/volumes`, { title: '卷一' }).expect(201);
    const chapter = await post(`/api/v1/works/${workId}/volumes/${volume.body.data.id}/chapters`, {
      title: '第一章'
    }).expect(201);
    chapterId = chapter.body.data.id as string;
  }

  /** 创建一条作者全局知识条目（服务端组装的数据源） */
  async function createEntry(text: string, extra: Record<string, unknown> = {}): Promise<string> {
    const res = await post('/api/v1/knowledge/entries', { scope: 'global', text, ...extra }).expect(201);
    return res.body.data.id as string;
  }

  /** 通过 HTTP 建任务（与前端一致），返回 task id */
  async function createTask(inputSummary: Record<string, unknown>): Promise<string> {
    const res = await post(`/api/v1/works/${workId}/chapters/${chapterId}/ai-tasks`, {
      tool: 'continue',
      idempotency_key: randomUUID(),
      input_summary: inputSummary
    }).expect(201);
    return res.body.data.task.id as string;
  }

  /** 取出生产装配的处理器并执行一次（e2e 不启 BullMQ Worker，手动驱动同一条链路） */
  async function runTask(taskId: string): Promise<{
    knowledgeBlock: string;
    subgraphBlock: string;
    contextCalls: Array<{ authorId: string; workId: string; request: { extra_entry_ids: string[] } }>;
  }> {
    const { AiTaskProcessor } = await import('../src/ai/ai-task.processor');
    const { AI_MODEL_PROVIDER } = await import('../src/ai/ai-model.provider');
    const processor = module.get(AiTaskProcessor);
    const contextPort = module.get(
      (await import('../src/knowledge/knowledge-context.service')).KnowledgeContextService
    );
    const model = module.get<{ generate: (ctx: unknown) => Promise<unknown> }>(AI_MODEL_PROVIDER);
    const contextSpy = vi.spyOn(contextPort, 'resolveForGeneration');
    const generateSpy = vi.spyOn(model, 'generate');

    await processor.process({ data: { taskId }, attemptsMade: 0, opts: { attempts: 3 } } as unknown as Job<{
      taskId: string;
    }>);

    const contextArg = generateSpy.mock.calls[0]?.[0] as
      | { knowledgePromptBlock?: string; subgraphPromptBlock?: string }
      | undefined;
    return {
      knowledgeBlock: contextArg?.knowledgePromptBlock ?? '',
      subgraphBlock: contextArg?.subgraphPromptBlock ?? '',
      contextCalls: contextSpy.mock.calls.map((call) => ({
        authorId: call[0],
        workId: call[1],
        request: call[2] as { extra_entry_ids: string[] }
      }))
    };
  }

  it('routes chapter generation through ContextPort when KNOWLEDGE_INJECTION is on', async () => {
    const entryId = await createEntry('灵气复苏三百年后的宗门政治。', {
      title: '宗门政治',
      entry_type: 'article'
    });
    const taskId = await createTask({ entry_ids: [entryId] });

    const outcome = await runTask(taskId);

    expect(outcome.contextCalls).toHaveLength(1);
    expect(outcome.contextCalls[0]).toMatchObject({ authorId, workId });
    expect(outcome.contextCalls[0]!.request.extra_entry_ids).toEqual([entryId]);
    expect(outcome.knowledgeBlock).toContain('【参考素材】');
    expect(outcome.knowledgeBlock).toContain('《宗门政治》');
    expect(outcome.knowledgeBlock).toContain('灵气复苏三百年后的宗门政治');

    const stored = await dataSource.query(
      `SELECT status, input_summary FROM ai_tasks WHERE id = $1`,
      [taskId]
    );
    expect(stored[0].status).toBe('succeeded');
    const snapshot = (stored[0].input_summary as { knowledge_injection?: { refs: { entry_id: string }[] } })
      .knowledge_injection;
    expect(snapshot?.refs.map((ref) => ref.entry_id)).toEqual([entryId]);
  });

  it('skips ContextPort and knowledge queries when KNOWLEDGE_INJECTION is off', async () => {
    const { env } = await import('../src/config/env');
    const original = env.KNOWLEDGE_INJECTION;
    env.KNOWLEDGE_INJECTION = false;
    try {
      const snapshotEntry = randomUUID();
      const taskId = await createTask({
        knowledge_injection: {
          refs: [
            {
              entry_id: snapshotEntry,
              title: '前端快照条目',
              entry_type: 'world',
              excerpt: '关闭态沿用前端快照',
              source: 'manual'
            }
          ],
          total_chars: 8,
          dropped_entry_ids: []
        }
      });

      const querySpy = vi.spyOn(dataSource, 'query');
      const outcome = await runTask(taskId);

      expect(outcome.contextCalls).toEqual([]);
      expect(outcome.knowledgeBlock).toContain('《前端快照条目》');
      const knowledgeQueries = querySpy.mock.calls.filter(([sql]) => /knowledge_entries|knowledge_work_refs/.test(String(sql)));
      expect(knowledgeQueries).toEqual([]);

      const stored = await dataSource.query(`SELECT status FROM ai_tasks WHERE id = $1`, [taskId]);
      expect(stored[0].status).toBe('succeeded');
    } finally {
      env.KNOWLEDGE_INJECTION = original;
    }
  });

  it('returns 429 with Retry-After once the author quota is exhausted, then recovers', async () => {
    const url = '/api/v1/knowledge/context';
    // 默认配额 30 次/分钟：打满窗口
    for (let i = 0; i < 30; i += 1) {
      await post(url, { work_id: workId, task_type: 'scene_write' }).expect(200);
    }
    const limited = await post(url, { work_id: workId, task_type: 'scene_write' }).expect(429);
    expect(limited.body.error.code).toBe('RATE_LIMITED');
    expect(limited.body.error.message).toContain('频繁');
    expect(limited.body.error.details.subcode).toBe('KNOWLEDGE_CONTEXT_RATE_LIMITED');
    const retryAfter = Number(limited.headers['retry-after']);
    expect(retryAfter).toBeGreaterThan(0);
    expect(limited.body.error.details.retry_after_seconds).toBe(retryAfter);

    // 窗口滚动（等价等待 60s：直接清掉该作者窗口 key）
    const { Redis } = await import('ioredis');
    const redis = new Redis(process.env.REDIS_URL ?? 'redis://127.0.0.1:6380', { lazyConnect: true });
    try {
      await redis.connect();
      await redis.del(`knowledge-context:rate:${authorId}`);
    } finally {
      await redis.quit();
    }
    await post(url, { work_id: workId, task_type: 'scene_write' }).expect(200);
  });
});
