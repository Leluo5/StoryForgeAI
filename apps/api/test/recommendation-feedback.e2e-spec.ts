// W20 T03 推荐负反馈接口集成测试（真实 PostgreSQL）
// 依据：docs/01-产品与设计/右侧面板强化设计.md §三（三档反馈、只降权不屏蔽、连续 3 次 7 天冷却、恢复默认偏好）
// 覆盖：
//   - 未登录 401 / 缺 CSRF 403
//   - POST feedback 三档写入并返回生效系数（0.3 / 0.5 / 0.8）
//   - 同类型连续 3 次 → 第 3 次返回 cooldown_until
//   - DELETE 撤销最新一条，无记录 404
//   - POST feedback/reset 清空偏好
//   - 跨作品 404
//   - 打分闭环：降权后 score 下降且 downranked=true；冷却类型不再出现在推荐结果

import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { clearAuthTables, destroyTestDatabase, testDatabaseUrl } from './test-database';

// 同 recommendation.e2e-spec.ts：不可在顶层静态 import src 模块（env 会在 PROCESS.env 赋值前定格）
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

describe('recommendation feedback endpoints (W20 T03, real PostgreSQL)', () => {
  let app: INestApplication;
  let dataSource: DataSource;
  let migrationDataSource: DataSource;
  let originalFlag: boolean;
  let A: Principal;

  beforeAll(async () => {
    const [{ AppModule }, { configureApp }, { createDataSource }, envMod] = await Promise.all([
      import('../src/app.module'),
      import('../src/app.setup'),
      import('../src/database/data-source'),
      import('../src/config/env')
    ]);
    originalFlag = envMod.env.RECOMMENDATION_V1;
    envMod.env.RECOMMENDATION_V1 = true; // 推荐开关默认关（D12），反馈端点同样受其门禁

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

  beforeEach(async () => {
    await clearAuthTables(dataSource);
    tagCache.clear();
    A = await bootstrap('fb');
  });

  afterAll(async () => {
    const { env } = await import('../src/config/env');
    env.RECOMMENDATION_V1 = originalFlag;
    if (app) await app.close();
    if (migrationDataSource) await destroyTestDatabase(migrationDataSource);
  }, 300_000);

  async function bootstrap(label: string): Promise<Principal> {
    const [{ AuthorEntity }, { PasswordService }, { WorkService }] = await Promise.all([
      import('../src/database/author.entity'),
      import('../src/auth/password.service'),
      import('../src/writing/work.service')
    ]);
    const author = await dataSource.getRepository(AuthorEntity).save({
      email: `fb-${label}-${randomUUID()}@example.com`,
      display_name: `Feedback ${label}`,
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
      title: `反馈作品 ${label}`,
      description: ''
    });
    return { session, authorId: author.id, workId: work.work.id };
  }

  function http(p: Principal) {
    const headers = { Cookie: [p.session.cookie, p.session.csrf] };
    return {
      post: (url: string, body: unknown = {}) =>
        request(app.getHttpServer()).post(url).set(headers).set('x-csrf-token', p.session.token).send(body as object),
      postNoCsrf: (url: string, body: unknown = {}) =>
        request(app.getHttpServer()).post(url).set(headers).send(body as object),
      del: (url: string) =>
        request(app.getHttpServer()).delete(url).set(headers).set('x-csrf-token', p.session.token),
      delNoCsrf: (url: string) => request(app.getHttpServer()).delete(url).set(headers)
    };
  }

  // 同一作品下 slug 唯一（uq_knowledge_tag_work），按 slug 复用标签，避免重复插入冲突
  const tagCache = new Map<string, string>();

  async function createEntry(text: string, type = 'setting', tagSlugs: string[] = ['玄幻']): Promise<string> {
    const [{ KnowledgeEntryEntity }, { KnowledgeTagEntity }, { KnowledgeEntryTagEntity }] = await Promise.all([
      import('../src/database/knowledge-entry.entity'),
      import('../src/database/knowledge-tag.entity'),
      import('../src/database/knowledge-entry-tag.entity')
    ]);
    const entry = await dataSource.getRepository(KnowledgeEntryEntity).save({
      id: randomUUID(),
      owner_id: A.authorId,
      library_scope: 'work',
      work_id: A.workId,
      entry_type: type,
      type_source: 'manual',
      title: text.slice(0, 200),
      title_key: text.slice(0, 200).toLowerCase(),
      original_text: text,
      content_hash: randomUUID().replace(/-/g, '').repeat(2).slice(0, 64),
      search_text: text,
      structure_status: 'ready'
    });
    for (const slug of tagSlugs) {
      let tagId = tagCache.get(slug);
      if (!tagId) {
        const tag = await dataSource.getRepository(KnowledgeTagEntity).save({
          id: randomUUID(),
          owner_id: A.authorId,
          scope: 'work',
          work_id: A.workId,
          slug,
          name: slug,
          category: 'theme',
          status: 'active'
        });
        tagId = tag.id;
        tagCache.set(slug, tagId);
      }
      await dataSource.getRepository(KnowledgeEntryTagEntity).save({ id: randomUUID(), entry_id: entry.id, tag_id: tagId });
    }
    return entry.id;
  }

  it('未登录 401，缺 CSRF 403', async () => {
    const entryId = await createEntry('御剑飞行的心法');
    const url = `/api/v1/works/${A.workId}/recommendations/${entryId}/feedback`;

    await request(app.getHttpServer()).post(url).send({ reason: 'irrelevant' }).expect(401);
    await request(app.getHttpServer()).delete(url).expect(401);

    const { postNoCsrf, delNoCsrf } = http(A);
    await postNoCsrf(url, { reason: 'irrelevant' }).expect(403);
    await delNoCsrf(url).expect(403);
    await postNoCsrf(`/api/v1/works/${A.workId}/recommendations/feedback/reset`).expect(403);
  });

  it('POST feedback：三档返回对应降权系数，未达阈值不冷却', async () => {
    const notInterested = await createEntry('御剑飞行的心法');
    const irrelevant = await createEntry('剑修渡劫体系', 'article');
    const alreadyKnown = await createEntry('宗门等级划分', 'inspiration');
    const { post } = http(A);

    const r1 = await post(`/api/v1/works/${A.workId}/recommendations/${notInterested}/feedback`, {
      reason: 'not_interested'
    }).expect(200);
    expect(r1.body.data).toMatchObject({
      entry_id: notInterested,
      entry_type: 'setting',
      reason: 'not_interested',
      weight: 0.3,
      cooldown_until: null,
      degraded: false
    });

    const r2 = await post(`/api/v1/works/${A.workId}/recommendations/${irrelevant}/feedback`, {
      reason: 'irrelevant'
    }).expect(200);
    expect(r2.body.data.weight).toBe(0.5);

    const r3 = await post(`/api/v1/works/${A.workId}/recommendations/${alreadyKnown}/feedback`, {
      reason: 'already_known'
    }).expect(200);
    expect(r3.body.data.weight).toBe(0.8);
    expect(r3.body.data.cooldown_until).toBeNull();

    // 同一 entry 再反馈取最新一条
    const again = await post(`/api/v1/works/${A.workId}/recommendations/${notInterested}/feedback`, {
      reason: 'already_known'
    }).expect(200);
    expect(again.body.data.weight).toBe(0.8);
  });

  it('非法 reason 422，跨作品 404', async () => {
    const entryId = await createEntry('御剑飞行的心法');
    const { post } = http(A);

    await post(`/api/v1/works/${A.workId}/recommendations/${entryId}/feedback`, { reason: 'boring' }).expect(422);
    await post(`/api/v1/works/${randomUUID()}/recommendations/${entryId}/feedback`, {
      reason: 'irrelevant'
    }).expect(404);
    await post(`/api/v1/works/${A.workId}/recommendations/${randomUUID()}/feedback`, {
      reason: 'irrelevant'
    }).expect(404);
    await post(`/api/v1/works/${randomUUID()}/recommendations/feedback/reset`).expect(404);
  });

  it('同类型连续 3 次：第 3 次返回 cooldown_until，冷却期该类型不再推荐', async () => {
    const first = await createEntry('御剑飞行的心法');
    const second = await createEntry('宗门等级划分');
    const third = await createEntry('剑修渡劫体系');
    await createEntry('影评方法论', 'article');
    const { post } = http(A);
    const fbUrl = (id: string) => `/api/v1/works/${A.workId}/recommendations/${id}/feedback`;

    await post(fbUrl(first), { reason: 'irrelevant' }).expect(200);
    const secondRes = await post(fbUrl(second), { reason: 'irrelevant' }).expect(200);
    expect(secondRes.body.data.cooldown_until).toBeNull();

    const thirdRes = await post(fbUrl(third), { reason: 'irrelevant' }).expect(200);
    expect(thirdRes.body.data.cooldown_until).not.toBeNull();
    expect(typeof thirdRes.body.data.cooldown_until).toBe('string');

    const recommend = await post(`/api/v1/works/${A.workId}/recommend`, {
      text_window: '主角御剑飞行来到山巅',
      work_tags: ['玄幻']
    }).expect(200);
    const types = (recommend.body.items as Array<{ type: string }>).map((item) => item.type);
    // 冷却类型整类过滤；同作品的 article 条目照常推荐
    expect(types).not.toContain('setting');
    expect(types).toContain('article');
  });

  it('DELETE feedback：撤销最新一条，无记录 404', async () => {
    const entryId = await createEntry('御剑飞行的心法');
    const { post, del } = http(A);
    const url = `/api/v1/works/${A.workId}/recommendations/${entryId}/feedback`;

    await post(url, { reason: 'not_interested' }).expect(200);
    const revoked = await del(url).expect(200);
    expect(revoked.body.data).toMatchObject({
      entry_id: entryId,
      entry_type: 'setting',
      reason: 'not_interested',
      weight: 1,
      cooldown_until: null,
      degraded: false
    });

    const missing = await del(url).expect(404);
    expect(missing.body.error.details.code).toBe('RECOMMEND_FEEDBACK_NOT_FOUND');
  });

  it('POST feedback/reset：清空该作品偏好并返回删除条数', async () => {
    const first = await createEntry('御剑飞行的心法');
    const second = await createEntry('宗门等级划分', 'article');
    const { post } = http(A);

    await post(`/api/v1/works/${A.workId}/recommendations/${first}/feedback`, { reason: 'not_interested' }).expect(200);
    await post(`/api/v1/works/${A.workId}/recommendations/${second}/feedback`, { reason: 'already_known' }).expect(200);

    const reset = await post(`/api/v1/works/${A.workId}/recommendations/feedback/reset`).expect(200);
    expect(reset.body.data).toEqual({ removed: 2 });

    const rows = await dataSource.query(
      'SELECT COUNT(*)::int AS n FROM recommendation_feedback WHERE work_id = $1',
      [A.workId]
    );
    expect(rows[0].n).toBe(0);
  });

  it('打分闭环：降权后 score 下降且 downranked=true，撤销后恢复', async () => {
    const entryId = await createEntry('御剑飞行的心法');
    const { post, del } = http(A);
    const recommendBody = { text_window: '主角御剑飞行来到山巅', work_tags: ['玄幻'], limit: 5 };

    const before = await post(`/api/v1/works/${A.workId}/recommend`, recommendBody).expect(200);
    const beforeItem = (before.body.items as Array<{ id: string; score: number; downranked: boolean }>).find(
      (item) => item.id === entryId
    )!;
    expect(beforeItem.downranked).toBe(false);

    // 用最弱一档（already_known ×0.8）保证降权后仍在展示阈值之上，可比较 score
    await post(`/api/v1/works/${A.workId}/recommendations/${entryId}/feedback`, { reason: 'already_known' }).expect(200);

    const after = await post(`/api/v1/works/${A.workId}/recommend`, recommendBody).expect(200);
    const afterItem = (after.body.items as Array<{ id: string; score: number; downranked: boolean }>).find(
      (item) => item.id === entryId
    )!;
    expect(afterItem.downranked).toBe(true);
    expect(afterItem.score).toBeLessThan(beforeItem.score);

    await del(`/api/v1/works/${A.workId}/recommendations/${entryId}/feedback`).expect(200);
    const restored = await post(`/api/v1/works/${A.workId}/recommend`, recommendBody).expect(200);
    const restoredItem = (restored.body.items as Array<{ id: string; score: number; downranked: boolean }>).find(
      (item) => item.id === entryId
    )!;
    expect(restoredItem.downranked).toBe(false);
    expect(restoredItem.score).toBe(beforeItem.score);
  });
});
