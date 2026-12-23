// T1.2 / T1.3 / T1.5 在线体验端点 e2e：
// - 访问码恒时比较后错误码与文案不变（401「访问码错误」）；
// - verify 成功写 HttpOnly Cookie（D-3=C），chat 优先读 Cookie 并兼容 X-Access-Token；
// - 访问码 verify 按「作品 + IP」限流，超限 429 + Retry-After。
// 说明：本文件不覆盖 SSE 正常流（需 response.end()，排在批次 2 T2.1），
//       chat 的正向用例用「无 Coze 绑定的作品」验证凭证已被接受（403 → 404 的差别）。
import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { AuthorEntity } from '../src/database/author.entity';
import { WorkEntity } from '../src/database/work.entity';
import { clearAuthTables, destroyTestDatabase, testDatabaseUrl } from './test-database';

const databaseUrl = testDatabaseUrl();
process.env.NODE_ENV = 'test';
process.env.DATABASE_URL = databaseUrl;

const COOKIE_NAME = 'storyforge_experience_token';

function setCookies(response: { headers: Record<string, unknown> }): string[] {
  const value = response.headers['set-cookie'] as string[] | string | undefined;
  if (!value) return [];
  return Array.isArray(value) ? value : [value];
}

function cookiePair(cookies: string[], name: string): string | undefined {
  return cookies.find((cookie) => cookie.startsWith(`${name}=`))?.split(';')[0];
}

describe('online experience access', () => {
  let app: INestApplication;
  let dataSource: DataSource;
  let authorId: string;
  let codedWorkId: string;
  let otherCodedWorkId: string;

  async function insertWork(overrides: Partial<WorkEntity>): Promise<string> {
    const work = await dataSource.getRepository(WorkEntity).save({
      id: randomUUID(),
      author_id: authorId,
      title: '体验作品',
      description: '',
      status: 'active',
      is_public: true,
      access_code: '',
      interaction_type: 'chat',
      suggested_questions: [],
      parameters: [],
      coze_meta: {},
      ...overrides
    });
    return work.id;
  }

  beforeAll(async () => {
    const [{ AppModule }, { configureApp }, { createDataSource }] = await Promise.all([
      import('../src/app.module'),
      import('../src/app.setup'),
      import('../src/database/data-source')
    ]);
    dataSource = createDataSource(databaseUrl);
    if (!dataSource.isInitialized) await dataSource.initialize();
    await dataSource.runMigrations();
    await clearAuthTables(dataSource);

    const author = await dataSource.getRepository(AuthorEntity).save({
      id: randomUUID(),
      email: 'experience-e2e@example.com',
      display_name: 'Experience Author',
      password_hash: 'not-used-by-experience-tests'
    });
    authorId = author.id;

    // codedWork：设访问码、无 Coze 绑定（chat 正向用例落到 404）
    codedWorkId = await insertWork({ access_code: 'SUN', coze_bot_id: null, pat_token: null });
    // otherCodedWork：另一个设访问码的作品，用于验证令牌与作品绑定（跨作品令牌 → 403）
    otherCodedWorkId = await insertWork({ access_code: 'MOON', coze_bot_id: null, pat_token: null });

    const module = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = module.createNestApplication();
    configureApp(app);
    await app.init();
  });

  afterAll(async () => {
    await app.close();
    await destroyTestDatabase(dataSource);
  });

  async function verifyCookie(workId: string, accessCode: string): Promise<string> {
    const response = await request(app.getHttpServer())
      .post(`/api/v1/experience/works/${workId}/verify`)
      .send({ access_code: accessCode })
      .expect(201);
    const pair = cookiePair(setCookies(response), COOKIE_NAME);
    expect(pair).toBeDefined();
    return pair!;
  }

  it('错误访问码仍是 401 + 原文案（恒时比较不改语义）', async () => {
    const wrong = await request(app.getHttpServer())
      .post(`/api/v1/experience/works/${codedWorkId}/verify`)
      .send({ access_code: 'BAD' })
      .expect(401);
    expect(wrong.body.error).toMatchObject({ code: 'UNAUTHORIZED', message: '访问码错误' });

    const lengthMismatch = await request(app.getHttpServer())
      .post(`/api/v1/experience/works/${codedWorkId}/verify`)
      .send({ access_code: 'SUNSHINE' })
      .expect(401);
    expect(lengthMismatch.body.error.message).toBe('访问码错误');
  });

  it('正确访问码写 HttpOnly Cookie，响应体 token 保留（过渡期兼容 X-Access-Token）', async () => {
    const response = await request(app.getHttpServer())
      .post(`/api/v1/experience/works/${codedWorkId}/verify`)
      .send({ access_code: 'SUN' })
      .expect(201);

    expect(response.body.data.granted).toBe(true);
    expect(typeof response.body.data.token).toBe('string');

    const setCookie = setCookies(response).find((cookie) => cookie.startsWith(`${COOKIE_NAME}=`));
    expect(setCookie).toBeDefined();
    expect(setCookie).toContain('HttpOnly');
    expect(setCookie).toContain('SameSite=Lax');
    expect(setCookie).toContain('Path=/');
    expect(setCookie).toContain(`Max-Age=${12 * 60 * 60}`);
    // 本地（NODE_ENV=test）不带 Secure，生产带 Secure（见部署手册 4.3.2）
    expect(setCookie).not.toContain('Secure');
  });

  it('chat：无凭证 403；有效 Cookie 通过访问控制（落到 404 未配置对话能力）', async () => {
    await request(app.getHttpServer())
      .post(`/api/v1/experience/works/${codedWorkId}/chat`)
      .send({ user_id: 'visitor', message: 'hi', conversation_id: null })
      .expect(403);

    const cookie = await verifyCookie(codedWorkId, 'SUN');
    const accepted = await request(app.getHttpServer())
      .post(`/api/v1/experience/works/${codedWorkId}/chat`)
      .set('Cookie', cookie)
      .send({ user_id: 'visitor', message: 'hi', conversation_id: null })
      .expect(404);
    expect(accepted.body.error.message).toBe('该作品未配置对话能力');
  });

  it('chat：Cookie 优先于 X-Access-Token（伪造头不覆盖有效 Cookie）', async () => {
    const cookie = await verifyCookie(codedWorkId, 'SUN');
    await request(app.getHttpServer())
      .post(`/api/v1/experience/works/${codedWorkId}/chat`)
      .set('Cookie', cookie)
      .set('X-Access-Token', 'forged.token.value')
      .send({ user_id: 'visitor', message: 'hi', conversation_id: null })
      .expect(404);
  });

  it('chat：兼容 X-Access-Token 请求头；Cookie 与作品不匹配时 403', async () => {
    const verified = await request(app.getHttpServer())
      .post(`/api/v1/experience/works/${codedWorkId}/verify`)
      .send({ access_code: 'SUN' })
      .expect(201);
    const token = verified.body.data.token as string;

    await request(app.getHttpServer())
      .post(`/api/v1/experience/works/${codedWorkId}/chat`)
      .set('X-Access-Token', token)
      .send({ user_id: 'visitor', message: 'hi', conversation_id: null })
      .expect(404);

    // 把 A 作品的令牌挂到 A 作品自己的路径上有效，换成 B 作品则 403（token 与 workId 绑定）
    await request(app.getHttpServer())
      .post(`/api/v1/experience/works/${otherCodedWorkId}/chat`)
      .set('Cookie', `${COOKIE_NAME}=${token}`)
      .send({ user_id: 'visitor', message: 'hi', conversation_id: null })
      .expect(403);
  });

  it('访问码 verify 超限返回 429（带 Retry-After），清空窗口后恢复', async () => {
    const { AUTH_RATE_LIMIT_CONFIG, AUTH_RATE_LIMITER } = await import('../src/auth/auth-rate-limit');
    const config = app.get<{ verifyPerMinute: number }>(AUTH_RATE_LIMIT_CONFIG);
    const limiter = app.get<{ keys: (pattern: string) => Promise<string[]>; del: (...keys: string[]) => Promise<number>; connect: () => Promise<unknown> }>(AUTH_RATE_LIMITER);

    const flush = async (): Promise<void> => {
      await limiter.connect().catch(() => undefined);
      const keys = await limiter.keys('auth:rate:experience-verify:*');
      if (keys.length > 0) await limiter.del(...keys);
    };

    await flush();
    config.verifyPerMinute = 2;
    try {
      const attempt = () => request(app.getHttpServer())
        .post(`/api/v1/experience/works/${codedWorkId}/verify`)
        .send({ access_code: 'BAD' });

      await attempt().expect(401);
      await attempt().expect(401);
      const limited = await attempt().expect(429);
      expect(Number(limited.headers['retry-after'])).toBeGreaterThan(0);
      expect(limited.body.error.code).toBe('RATE_LIMITED');
      expect(limited.body.error.details).toMatchObject({ subcode: 'AUTH_RATE_LIMITED', max: 2 });

      await flush();
      await request(app.getHttpServer())
        .post(`/api/v1/experience/works/${codedWorkId}/verify`)
        .send({ access_code: 'SUN' })
        .expect(201);
    } finally {
      config.verifyPerMinute = 0;
      await flush();
    }
  });
});
