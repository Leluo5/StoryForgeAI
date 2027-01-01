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
      // 07 T5.1：collab 段随 JSON 一起下发——进程内计数与窗口起点恒可读，数据库来源在健康库上非 null、无来源错误
      expect(res.body.data.collab).toMatchObject({
        window_started_at: expect.any(String),
        conflict_409: expect.any(Number),
        saves_since_start: expect.any(Number),
        saves_24h: expect.any(Number),
        notifications_unread: expect.any(Number),
        runtime_flag_warnings: expect.any(Number),
        errors: []
      });
      expect(res.body.data.collab.audit_daily).toHaveLength(7);
      // R-1：JSON 端点同样接受 Authorization: Bearer
      const viaBearer = await request(app.getHttpServer())
        .get('/api/v1/ops/metrics')
        .set('Authorization', 'Bearer test-ops-token-0123456789')
        .expect(200);
      expect(viaBearer.body.data.tasks.window_hours).toBe(24);
    } finally {
      env.OPS_METRICS_TOKEN = original;
    }
  });

  // R-1 · Prometheus 抓取端点（ADR-0008 §3.2）：鉴权口径与 JSON 端点一致，正文为文本格式 0.0.4
  it('GET /api/v1/ops/metrics/prometheus：未配置 404；错令牌 404；Bearer / x-ops-token 均 200', async () => {
    const [{ env }, { PROMETHEUS_CONTENT_TYPE }] = await Promise.all([
      import('../src/config/env'),
      import('../src/ops/ops.controller')
    ]);
    const original = env.OPS_METRICS_TOKEN;
    try {
      env.OPS_METRICS_TOKEN = undefined;
      await request(app.getHttpServer()).get('/api/v1/ops/metrics/prometheus').expect(404);

      env.OPS_METRICS_TOKEN = 'test-ops-token-0123456789';
      await request(app.getHttpServer())
        .get('/api/v1/ops/metrics/prometheus')
        .set('Authorization', 'Bearer wrong-token')
        .expect(404);
      await request(app.getHttpServer()).get('/api/v1/ops/metrics/prometheus').expect(404);

      const viaBearer = await request(app.getHttpServer())
        .get('/api/v1/ops/metrics/prometheus')
        .set('Authorization', 'Bearer test-ops-token-0123456789')
        .expect(200)
        .expect('Content-Type', PROMETHEUS_CONTENT_TYPE)
        .expect('Cache-Control', 'no-store');
      expect(viaBearer.text).toContain('storyforge_up 1\n');
      expect(viaBearer.text).toContain('# TYPE storyforge_http_request_duration_seconds histogram\n');
      expect(viaBearer.text).toContain('# TYPE storyforge_sse_connections_opened_total counter\n');
      // 上一用例已请求过就绪探针：计数器有该路由，但只计数的路由不进直方图
      expect(viaBearer.text).toMatch(/storyforge_http_requests_total\{method="GET",route="\/api\/v1\/health\/ready",status="200"\} [1-9]\d*\n/);
      expect(viaBearer.text).not.toContain('route="/api/v1/health/ready",le=');
      expect(viaBearer.text).toContain('storyforge_queue_jobs{queue="agent-task-turn",state="waiting"}');
      // 07 T5.1：collab 段以 storyforge_collab_* 暴露；审计日桶带 day 标签
      expect(viaBearer.text).toContain('# TYPE storyforge_collab_save_conflicts_total counter\n');
      expect(viaBearer.text).toContain('# TYPE storyforge_collab_saves gauge\n');
      expect(viaBearer.text).toContain('# TYPE storyforge_collab_audit_events gauge\n');
      expect(viaBearer.text).toMatch(/storyforge_collab_audit_events\{day="\d{4}-\d{2}-\d{2}"} \d+\n/);
      expect(viaBearer.text).toContain('# TYPE storyforge_collab_notifications_unread gauge\n');
      expect(viaBearer.text).not.toContain('storyforge_metrics_source_error');

      const viaHeader = await request(app.getHttpServer())
        .get('/api/v1/ops/metrics/prometheus')
        .set('x-ops-token', 'test-ops-token-0123456789')
        .expect(200)
        .expect('Content-Type', PROMETHEUS_CONTENT_TYPE);
      expect(viaHeader.text).toContain('storyforge_up 1\n');
    } finally {
      env.OPS_METRICS_TOKEN = original;
    }
  });
});
