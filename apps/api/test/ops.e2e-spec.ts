// M6 T01/T05 就绪探针与运维指标端点（真实 PostgreSQL + Redis）
// 覆盖：/health 存活、/health/ready 就绪、/ops/metrics 令牌门禁（无/错令牌 404，配置后 200）。
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { clearAuthTables, destroyTestDatabase, testDatabaseUrl } from './test-database';

const databaseUrl = testDatabaseUrl();
process.env.NODE_ENV = 'test';
process.env.DATABASE_URL = databaseUrl;

describe('ops endpoints (M6 T01/T05, real PostgreSQL + Redis)', () => {
  let app: INestApplication;
  let dataSource: DataSource;
  let migrationDataSource: DataSource;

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

  afterAll(async () => {
    await app.close();
    await destroyTestDatabase(migrationDataSource);
  });

  it('GET /api/v1/health 存活探针不受依赖影响', async () => {
    const res = await request(app.getHttpServer()).get('/api/v1/health').expect(200);
    expect(res.body.data).toEqual({ status: 'ok' });
  });

  it('GET /api/v1/health/ready 就绪：DB 与 Redis 均通过', async () => {
    const res = await request(app.getHttpServer()).get('/api/v1/health/ready').expect(200);
    expect(res.body.data).toEqual({ status: 'ready', checks: { db: true, redis: true } });
  });

  it('GET /api/v1/ops/metrics：未配置令牌 404；错令牌 404；配置后 200', async () => {
    const { env } = await import('../src/config/env');
    const original = env.OPS_METRICS_TOKEN;
    try {
      env.OPS_METRICS_TOKEN = undefined;
      await request(app.getHttpServer()).get('/api/v1/ops/metrics').expect(404);

      env.OPS_METRICS_TOKEN = 'test-ops-token-0123456789';
      await request(app.getHttpServer())
        .get('/api/v1/ops/metrics')
        .set('x-ops-token', 'wrong-token')
        .expect(404);

      const res = await request(app.getHttpServer())
        .get('/api/v1/ops/metrics')
        .set('x-ops-token', 'test-ops-token-0123456789')
        .expect(200);
      expect(res.body.data.tasks.window_hours).toBe(24);
      expect(res.body.data.sse).toMatchObject({ open: 0, opened: 0, closed: 0 });
    } finally {
      env.OPS_METRICS_TOKEN = original;
    }
  });
});
