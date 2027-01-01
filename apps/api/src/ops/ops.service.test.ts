// M6 T05 就绪探针与四类观测指标（真实 PostgreSQL + Redis）
// 覆盖：readiness（DB+Redis）、Redis 不可达 → 503、失败率/P95/队列计数/SSE 计数。
import { ServiceUnavailableException } from '@nestjs/common';
import type { DataSource } from 'typeorm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { createWritingFixture, destroyWritingFixture, type WritingFixture } from '../../test/writing-fixture';
import { env } from '../config/env';
import type { HttpMetricsSnapshot } from './http-metrics';
import { OpsService } from './ops.service';

const SSE_STUB = { stats: () => ({ open: 2, opened: 5, closed: 3 }) };
const FLAGS_STUB = { countWarningsForSystem: async () => 0 };
/** 保存冲突所在路由的 Express 模式；断言写字面量而不是引用服务内常量，拼错能在这里暴露 */
const CHANGES_ROUTE = '/api/v1/works/:workId/chapters/:chapterId/changes';
const DAY_MS = 86_400_000;

describe('OpsService（真实 PostgreSQL + Redis）', () => {
  let fixture: WritingFixture;
  let service: OpsService;
  let changeSequence = 0;

  beforeEach(async () => {
    fixture = await createWritingFixture();
    service = new OpsService(fixture.dataSource, SSE_STUB as never, FLAGS_STUB as never);
  });

  afterEach(async () => {
    await destroyWritingFixture(fixture);
  });

  async function insertTask(input: {
    status: 'succeeded' | 'failed';
    updatedAt: string;
  }): Promise<string> {
    const id = randomUUID();
    await fixture.dataSource.query(
      `INSERT INTO ai_tasks
         (id, idempotency_key, work_id, scope, tool, input_summary, base_version, status,
          event_seq, attempts, created_by, created_at, updated_at)
       VALUES ($1, $2, $3, 'chapter', 'continue', '{}'::jsonb, 0, $4, 0, 0, $5, $6, $6)`,
      [id, `ops-${id}`, fixture.workId, input.status, fixture.authorId, input.updatedAt]
    );
    return id;
  }

  async function insertSpan(taskId: string, startedAt: string, finishedAt: string): Promise<void> {
    await fixture.dataSource.query(
      `INSERT INTO ai_task_events (id, task_id, event_seq, type, payload, created_at)
       VALUES ($1, $2, 1, 'running', '{}'::jsonb, $3), ($4, $2, 2, 'succeeded', '{}'::jsonb, $5)`,
      [randomUUID(), taskId, startedAt, randomUUID(), finishedAt]
    );
  }

  // 07 T5.1 collab 段的造数：chapter_changes / audit_logs / notifications 各自按时间插入，全部参数绑定
  async function insertChapterChange(createdAt: Date): Promise<void> {
    changeSequence += 1;
    await fixture.dataSource.query(
      `INSERT INTO chapter_changes
         (id, chapter_id, author_id, change_id, client_id, sequence, base_version, server_version,
          operations, content_hash, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, 0, 1, $7::jsonb, $8, $9)`,
      [randomUUID(), fixture.chapterId, fixture.authorId, randomUUID(), fixture.clientId, changeSequence, '{}', 'a'.repeat(64), createdAt.toISOString()]
    );
  }

  async function insertAudit(createdAt: Date): Promise<void> {
    await fixture.dataSource.query(
      `INSERT INTO audit_logs (id, actor_id, action, target_type, target_id, detail, created_at)
       VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7)`,
      [randomUUID(), fixture.authorId, 'ops_metrics_test', 'work', fixture.workId, '{}', createdAt.toISOString()]
    );
  }

  async function insertNotification(readAt: Date | null): Promise<void> {
    await fixture.dataSource.query(
      `INSERT INTO notifications (id, recipient_id, type, content, read_at)
       VALUES ($1, $2, $3, $4, $5)`,
      [randomUUID(), fixture.authorId, 'system', 'ops 指标用例', readAt === null ? null : readAt.toISOString()]
    );
  }

  it('readiness：DB 与 Redis 均可用 → ready', async () => {
    const result = await service.readiness();
    expect(result).toEqual({ status: 'ready', checks: { db: true, redis: true } });
  });

  it('readiness：Redis 不可达 → 503 NOT_READY，且 DB 检查仍执行', async () => {
    const original = env.REDIS_URL;
    env.REDIS_URL = 'redis://127.0.0.1:1';
    try {
      await expect(service.readiness()).rejects.toBeInstanceOf(ServiceUnavailableException);
      await expect(service.readiness()).rejects.toMatchObject({
        response: { code: 'NOT_READY', details: { db: true, redis: false } }
      });
    } finally {
      env.REDIS_URL = original;
    }
  });

  it('metrics：失败率、生成 P95、四队列计数与 SSE 计数', async () => {
    const now = new Date();
    const startedAt = new Date(now.getTime() - 3_600_000).toISOString();
    const finishedAt = new Date(now.getTime() - 3_600_000 + 2_000).toISOString();

    for (let index = 0; index < 3; index += 1) {
      const taskId = await insertTask({ status: 'succeeded', updatedAt: now.toISOString() });
      await insertSpan(taskId, startedAt, finishedAt);
    }
    await insertTask({ status: 'failed', updatedAt: now.toISOString() });
    // 窗口外（48h 前）任务不计入
    await insertTask({
      status: 'failed',
      updatedAt: new Date(now.getTime() - 48 * 3_600_000).toISOString()
    });

    const metrics = await service.metrics();

    expect(metrics.tasks).toMatchObject({
      window_hours: 24,
      finished: 4,
      failed: 1,
      failure_rate: 0.25,
      generation_samples: 3
    });
    expect(metrics.tasks.generation_p95_ms).toBeGreaterThanOrEqual(1_999);
    expect(metrics.tasks.generation_p95_ms).toBeLessThanOrEqual(2_001);

    // R-1：agent-task-turn 队列纳入观测（队列深度 3 类 → 4 类）
    expect(Object.keys(metrics.queue).sort()).toEqual([
      'agent-task-turn',
      'ai-task',
      'collab-archive',
      'knowledge-jobs'
    ]);
    expect(metrics.sse).toEqual({ open: 2, opened: 5, closed: 3 });
  });

  // R-1：任务统计读取失败不再静默为 0，带 error 供 Prometheus 端点标记来源错误
  it('metrics：任务统计读取失败 → tasks.error 为错误信息且 failure_rate / P95 为 null；队列仍可读', async () => {
    const broken = new OpsService(
      {
        query: async () => {
          throw new Error('relation "ai_tasks" does not exist');
        }
      } as unknown as DataSource,
      SSE_STUB as never,
      FLAGS_STUB as never
    );
    const metrics = await broken.metrics();
    expect(metrics.tasks).toEqual({
      window_hours: 24,
      finished: 0,
      failed: 0,
      failure_rate: null,
      generation_p95_ms: null,
      generation_samples: 0,
      error: 'relation "ai_tasks" does not exist'
    });
    expect(metrics.tasks.error).toBe('relation "ai_tasks" does not exist');
    for (const queue of ['ai-task', 'agent-task-turn', 'knowledge-jobs', 'collab-archive']) {
      expect(metrics.queue[queue]).toBeDefined();
    }
    // 07 T5.1：数据库来源全部失败时 collab 段逐项降级——指标为 null、来源按固定顺序登记；
    // 进程内计数与窗口起点不依赖数据库，仍可读
    expect(metrics.collab).toEqual({
      window_started_at: expect.any(String),
      conflict_409: 0,
      saves_since_start: null,
      conflict_rate: null,
      saves_24h: null,
      audit_daily: null,
      notifications_unread: null,
      runtime_flag_warnings: 0,
      errors: ['collab:saves', 'collab:audit_daily', 'collab:notifications_unread']
    });
  });

  // 07 T5.1 · collab 段：409 不落库，冲突率只能取「进程启动至今」的同窗口径（分子进程内计数、分母 chapter_changes）
  it('metrics.collab：冲突率取进程启动至今同窗，另给近 24h 保存数、近 7 个 UTC 日审计、未读数与开关告警数', async () => {
    const now = new Date();
    const startedAt = new Date(now.getTime() - 3_600_000);
    const flags = { countWarningsForSystem: async () => 2 };
    const collabService = new OpsService(fixture.dataSource, SSE_STUB as never, flags as never, () => startedAt);
    const http: HttpMetricsSnapshot = {
      requests: [
        { method: 'POST', route: CHANGES_ROUTE, status: 409, count: 2 },
        // 同路由的 200 与其它路由的 409 都不计入冲突数
        { method: 'POST', route: CHANGES_ROUTE, status: 200, count: 5 },
        { method: 'POST', route: '/api/v1/works/:workId', status: 409, count: 7 }
      ],
      durations: []
    };
    // 先取基线：夹具建作品时可能已写入审计 / 通知，断言用「基线 + 增量」而不是绝对值
    const baseline = (await collabService.metrics(http)).collab;

    // 进程启动后 3 次保存；启动前 2h（仍在近 24h 内）与 48h（窗外）各 1 次
    for (let index = 0; index < 3; index += 1) await insertChapterChange(now);
    await insertChapterChange(new Date(now.getTime() - 2 * 3_600_000));
    await insertChapterChange(new Date(now.getTime() - 48 * 3_600_000));
    // 审计：当日 2 条；6 天前 1 条（落在窗口首日）；7 天前 1 条（窗口外）
    await insertAudit(now);
    await insertAudit(now);
    await insertAudit(new Date(now.getTime() - 6 * DAY_MS));
    await insertAudit(new Date(now.getTime() - 7 * DAY_MS));
    await insertNotification(null);
    await insertNotification(null);
    await insertNotification(now);

    const collab = (await collabService.metrics(http)).collab;
    const sinceStart = baseline.saves_since_start! + 3;
    expect(collab).toEqual({
      window_started_at: startedAt.toISOString(),
      conflict_409: 2,
      saves_since_start: sinceStart,
      conflict_rate: Number((2 / sinceStart).toFixed(4)),
      saves_24h: baseline.saves_24h! + 4,
      audit_daily: baseline.audit_daily!.map((bucket, index) => ({
        ...bucket,
        count: bucket.count + [1, 0, 0, 0, 0, 0, 2][index]!
      })),
      notifications_unread: baseline.notifications_unread! + 2,
      runtime_flag_warnings: 2,
      errors: []
    });

    // 7 个桶按 UTC 日期严格递增、相邻恰差 1 天
    const days = collab.audit_daily!;
    expect(days).toHaveLength(7);
    const dayMs = days.map((bucket) => Date.parse(`${bucket.day}T00:00:00.000Z`));
    for (let index = 1; index < dayMs.length; index += 1) {
      expect(dayMs[index]! - dayMs[index - 1]!).toBe(DAY_MS);
    }
  });

  it('metrics.collab：无保存时 conflict_rate 为 null；冲突数只取保存路由的 409', async () => {
    const none = await service.metrics({ requests: [], durations: [] });
    expect(none.collab).toMatchObject({
      conflict_409: 0,
      saves_since_start: 0,
      conflict_rate: null,
      saves_24h: 0,
      audit_daily: new Array(7).fill(expect.anything()),
      errors: []
    });
    // 默认窗口起点 = 当前时间 − 进程 uptime，不会晚于现在
    expect(Date.parse(none.collab.window_started_at)).toBeLessThanOrEqual(Date.now());

    const conflictsOnly = await service.metrics({
      requests: [{ method: 'POST', route: CHANGES_ROUTE, status: 409, count: 3 }],
      durations: []
    });
    expect(conflictsOnly.collab).toMatchObject({ conflict_409: 3, saves_since_start: 0, conflict_rate: null });
  });

  it('metrics.collab：某一来源读取失败 → 该指标 null、errors 记 collab:<指标>，其余指标不受影响', async () => {
    const realQuery = fixture.dataSource.query.bind(fixture.dataSource);
    const flags = {
      countWarningsForSystem: async () => {
        throw new Error('runtime flags unavailable');
      }
    };
    const partial = new OpsService(
      {
        query: (sql: string, params?: unknown[]) =>
          sql.includes('FROM audit_logs')
            ? Promise.reject(new Error('relation "audit_logs" does not exist'))
            : realQuery(sql, params)
      } as unknown as DataSource,
      SSE_STUB as never,
      flags as never
    );
    const collab = (await partial.metrics({ requests: [], durations: [] })).collab;
    expect(collab).toEqual({
      window_started_at: expect.any(String),
      conflict_409: 0,
      saves_since_start: 0,
      conflict_rate: null,
      saves_24h: 0,
      audit_daily: null,
      notifications_unread: expect.any(Number),
      runtime_flag_warnings: null,
      errors: ['collab:audit_daily', 'collab:runtime_flag_warnings']
    });
  });
});
