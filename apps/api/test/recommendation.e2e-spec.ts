// M-Rec-1 T07 推荐集成测试（真实 PostgreSQL）
// 依据：docs/04-功能交付档案/M-Rec-1-智能推荐/02-技术方案.md §五 接口与契约、§九 性能口径
// 覆盖：
//   - recommend 正常返回（条目命中、pool_size、契约结构）
//   - recommend 空上下文无候选 → 冷启动空面板
//   - events 批量上报落库
//   - 跨作品请求 → 404（作品归属校验，不泄露存在性）
//   - 事件存储不可用 → HTTP 200 + degraded=true（fail-open，D10：事件 5xx 不影响主路径）
//   - recommend 内部异常 → HTTP 200 + 空列表 + degraded=true（fail-open，D02）

import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { clearAuthTables, destroyTestDatabase, testDatabaseUrl } from './test-database';

// 注意：不可在顶层静态 import src 模块 —— 那会在下方 process.env.DATABASE_URL 赋值前
// 触发 config/env.ts 的 dotenv 加载，env.DATABASE_URL 定格为 .env 的 5433 开发库，
// 导致 TypeOrmModule.forRoot 连错端口（ECONNREFUSED 127.0.0.1:5433）。
// 改为 beforeAll 内动态 import（彼时 process.env 已指向测试库 54333），与 knowledge-isolation 一致。
type RecommendationServiceClass = typeof import('../src/knowledge/recommendation/recommendation.service').RecommendationService;
type RecommendationEventsServiceClass = typeof import('../src/knowledge/recommendation/recommendation-events.service').RecommendationEventsService;
let RecommendationServiceCls: RecommendationServiceClass;
let RecommendationEventsServiceCls: RecommendationEventsServiceClass;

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
}

function withSession(app: INestApplication, p: Principal) {
  const post = (url: string, body: unknown = {}) =>
    request(app.getHttpServer())
      .post(url)
      .set('Cookie', [p.session.cookie, p.session.csrf])
      .set('x-csrf-token', p.session.token)
      .send(body as object);
  return { post };
}

describe('recommendation integration (real PostgreSQL)', () => {
  let app: INestApplication;
  let dataSource: DataSource;
  let migrationDataSource: DataSource;
  let A: Principal;

  beforeAll(async () => {
    const [{ AppModule }, { configureApp }, { createDataSource }, recommendationMod, eventsMod, envMod] = await Promise.all([
      import('../src/app.module'),
      import('../src/app.setup'),
      import('../src/database/data-source'),
      import('../src/knowledge/recommendation/recommendation.service'),
      import('../src/knowledge/recommendation/recommendation-events.service'),
      import('../src/config/env')
    ]);
    RecommendationServiceCls = recommendationMod.RecommendationService;
    RecommendationEventsServiceCls = eventsMod.RecommendationEventsService;
    envMod.env.RECOMMENDATION_V1 = true; // 开关默认 false，主路径用例需显式开启（D12）
    migrationDataSource = createDataSource(databaseUrl);
    if (!migrationDataSource.isInitialized) await migrationDataSource.initialize();
    await migrationDataSource.runMigrations();
    await clearAuthTables(migrationDataSource);

    const module = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = module.createNestApplication();
    configureApp(app);
    await app.init();
    dataSource = module.get(DataSource);
  }, 120_000);

  beforeEach(async () => {
    await clearAuthTables(dataSource);
    A = await bootstrap('rec');
  });

  afterAll(async () => {
    const { env } = await import('../src/config/env');
    env.RECOMMENDATION_V1 = false;
    if (app) await app.close();
    if (migrationDataSource) await destroyTestDatabase(migrationDataSource);
  });

  async function bootstrap(label: string): Promise<Principal> {
    const [{ AuthorEntity }, { PasswordService }, { WorkService }] = await Promise.all([
      import('../src/database/author.entity'),
      import('../src/auth/password.service'),
      import('../src/writing/work.service')
    ]);
    const author = await dataSource.getRepository(AuthorEntity).save({
      email: `rec-${label}-${randomUUID()}@example.com`,
      display_name: `Rec ${label}`,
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
    const work = await new WorkService(dataSource).create(author.id, {
      title: `推荐作品 ${label}`,
      description: ''
    });
    return { session, authorId: author.id, workId: work.work.id };
  }

  async function createEntry(p: Principal, scope: 'global' | 'work', text: string, tagSlugs: string[] = []): Promise<string> {
    const [{ KnowledgeEntryEntity }, { KnowledgeTagEntity }, { KnowledgeEntryTagEntity }] = await Promise.all([
      import('../src/database/knowledge-entry.entity'),
      import('../src/database/knowledge-tag.entity'),
      import('../src/database/knowledge-entry-tag.entity')
    ]);
    const entry = await dataSource.getRepository(KnowledgeEntryEntity).save({
      id: randomUUID(),
      owner_id: p.authorId,
      library_scope: scope,
      work_id: scope === 'work' ? p.workId : null,
      entry_type: 'setting',
      type_source: 'manual',
      title: text.slice(0, 200),
      title_key: text.slice(0, 200).toLowerCase(),
      original_text: text,
      content_hash: randomUUID().replace(/-/g, '').repeat(2).slice(0, 64),
      search_text: text,
      structure_status: 'ready'
    });
    for (const slug of tagSlugs) {
      const tag = await dataSource.getRepository(KnowledgeTagEntity).save({
        id: randomUUID(),
        owner_id: p.authorId,
        scope: scope === 'work' ? 'work' : 'author',
        work_id: scope === 'work' ? p.workId : null,
        slug,
        name: slug,
        category: 'theme',
        status: 'active'
      });
      await dataSource.getRepository(KnowledgeEntryTagEntity).save({ id: randomUUID(), entry_id: entry.id, tag_id: tag.id });
    }
    return entry.id;
  }

  it('recommend 正常返回：work/global 条目命中，契约结构完整', async () => {
    await createEntry(A, 'work', '御剑飞行的心法口诀', ['玄幻']);
    await createEntry(A, 'global', '剑修渡劫体系说明', ['修真']);
    const { post } = withSession(app, A);

    const r = await post(`/api/v1/works/${A.workId}/recommend`, {
      text_window: '主角御剑飞行来到山巅',
      work_tags: ['玄幻'],
      req_id: 'rec-req-1'
    }).expect(200);

    const body = r.body;
    expect(body.req_id).toBe('rec-req-1');
    expect(body.degraded).toBe(false);
    expect(body.reasons).toEqual([]);
    expect(body.pool_size).toBeGreaterThan(0);
    expect(body.items.length).toBeGreaterThan(0);
    expect(body.items.length).toBeLessThanOrEqual(8);
    const item = body.items[0];
    expect(item.id).toBeTruthy();
    expect(item.score).toBeGreaterThanOrEqual(0);
    expect(item.score).toBeLessThanOrEqual(1);
    expect(item.reason).toBeTruthy();
    expect(item.actions).toContain('cite');
  });

  it('recommend 空上下文且无候选 → 冷启动空面板', async () => {
    const { post } = withSession(app, A);
    const r = await post(`/api/v1/works/${A.workId}/recommend`, {
      text_window: '',
      work_tags: [],
      req_id: 'rec-req-empty'
    }).expect(200);
    expect(r.body.items).toEqual([]);
    expect(r.body.empty_reason).toBe('cold_start');
  });

  it('events 批量上报落库：impress/cite 被记录', async () => {
    const entryId = await createEntry(A, 'global', '事件测试条目');
    const { post } = withSession(app, A);

    const r = await post(`/api/v1/works/${A.workId}/recommend/events`, {
      events: [
        { type: 'impress', entry_id: entryId, position: 0 },
        { type: 'cite', entry_id: entryId }
      ]
    }).expect(200);

    expect(r.body.recorded).toBe(2);
    expect(r.body.rejected).toBe(0);
    expect(r.body.degraded).toBe(false);

    const rows = await dataSource.query('SELECT COUNT(*)::int AS n FROM recommendation_events WHERE work_id = $1', [A.workId]);
    expect(rows[0].n).toBe(2);
  });

  it('跨作品请求 → 404（作品归属校验）', async () => {
    const { post } = withSession(app, A);
    await post(`/api/v1/works/${randomUUID()}/recommend`, { text_window: '' }).expect(404);
    await post(`/api/v1/works/${randomUUID()}/recommend/events`, {
      events: [{ type: 'impress', entry_id: randomUUID() }]
    }).expect(404);
  });

  it('开关关闭：recommend / events 均 404（D12 回滚口径）', async () => {
    const { env } = await import('../src/config/env');
    const saved = env.RECOMMENDATION_V1;
    env.RECOMMENDATION_V1 = false;
    try {
      const { post } = withSession(app, A);
      const r = await post(`/api/v1/works/${A.workId}/recommend`, { text_window: '御剑飞行' }).expect(404);
      expect(r.body.error.details.code).toBe('RECOMMENDATION_DISABLED');
      await post(`/api/v1/works/${A.workId}/recommend/events`, {
        events: [{ type: 'impress', entry_id: randomUUID() }]
      }).expect(404);
    } finally {
      env.RECOMMENDATION_V1 = saved;
    }
  });

  it('事件存储不可用 → HTTP 200 + degraded=true（fail-open，D10）', async () => {
    // 覆盖事件服务 record 为「存储不可用」结果（真实 record 内部 catch 后返回 degraded），
    // 断言 controller 仍返回 HTTP 200、不抛 5xx，且 cite 主路径不受影响（D10）。
    // 仅在用例内构建覆盖实例，避免 beforeAll 叠加 3 个 Nest 应用导致 hook 超时。
    const [{ AppModule }, { configureApp }] = await Promise.all([
      import('../src/app.module'),
      import('../src/app.setup')
    ]);
    const module = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(RecommendationEventsServiceCls)
      .useValue({
        record: async () => ({ recorded: 0, rejected: 1, degraded: true }),
        loadSignals: async () => ({ recent_positive_ids: [], blocked_ids: [], degraded: true })
      })
      .compile();
    const failApp = module.createNestApplication();
    configureApp(failApp);
    await failApp.init();
    try {
      const { post } = withSession(failApp, A);
      const r = await post(`/api/v1/works/${A.workId}/recommend/events`, {
        events: [{ type: 'cite', entry_id: randomUUID() }]
      }).expect(200);
      expect(r.body.recorded).toBe(0);
      expect(r.body.rejected).toBe(1);
      expect(r.body.degraded).toBe(true);
    } finally {
      await failApp.close();
    }
  }, 120_000);

  it('recommend 内部异常 → HTTP 200 + 空列表 + degraded=true（fail-open，D02）', async () => {
    const [{ AppModule }, { configureApp }] = await Promise.all([
      import('../src/app.module'),
      import('../src/app.setup')
    ]);
    const module = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(RecommendationServiceCls)
      .useValue({
        recommend: async () => {
          throw new Error('rec engine down');
        }
      })
      .compile();
    const failApp = module.createNestApplication();
    configureApp(failApp);
    await failApp.init();
    try {
      const { post } = withSession(failApp, A);
      const r = await post(`/api/v1/works/${A.workId}/recommend`, {
        text_window: '主角御剑飞行',
        req_id: 'fail-req'
      }).expect(200);
      expect(r.body.items).toEqual([]);
      expect(r.body.pool_size).toBe(0);
      expect(r.body.degraded).toBe(true);
      expect(r.body.reasons).toContain('one_hop_failed');
      expect(r.body.req_id).toBe('fail-req');
    } finally {
      await failApp.close();
    }
  }, 120_000);
});
