import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { requestIdSchema } from '@storyforge/contracts';
import request from 'supertest';
import { testDatabaseUrl } from './test-database';

// TS-06：先钉住测试库连接串，再在 beforeAll 里动态导入 AppModule / app.setup。
// 静态 import 会在下面这行赋值之前求值 AppDataSource（= createDataSource()，模块加载时读取
// process.env.DATABASE_URL 并缓存），顶层赋值对它无效；release-env.test 的 vi.resetModules()
// 又会让本文件重新求值整张模块图，拿到其 afterEach 原样恢复的任意值（本地为 .env 的开发库）。
// 与 auth.e2e-spec 同一写法。
process.env.NODE_ENV = 'test';
process.env.DATABASE_URL = testDatabaseUrl();

describe('HTTP envelope', () => {
  let app: INestApplication;

  beforeAll(async () => {
    const [{ AppModule }, { configureApp }] = await Promise.all([
      import('../src/app.module'),
      import('../src/app.setup')
    ]);
    const module = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = module.createNestApplication();
    configureApp(app);
    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  it('uses one UUID for success, errors and the response header', async () => {
    const missing = await request(app.getHttpServer()).get('/api/v1/missing').expect(404);
    expect(requestIdSchema.parse(missing.body.request_id)).toBe(missing.headers['x-request-id']);
    expect(missing.body).toEqual({
      error: { code: 'NOT_FOUND', message: 'Cannot GET /api/v1/missing' },
      request_id: missing.headers['x-request-id']
    });

    const health = await request(app.getHttpServer()).get('/api/v1/health').expect(200);
    expect(health.body).toEqual({
      data: { status: 'ok' },
      request_id: health.headers['x-request-id']
    });
    expect(requestIdSchema.safeParse(health.body.request_id).success).toBe(true);
  });
});
