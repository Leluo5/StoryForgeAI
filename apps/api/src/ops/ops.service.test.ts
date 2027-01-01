// M6 T05 就绪探针与四类观测指标（真实 PostgreSQL + Redis）
// 覆盖：readiness（DB+Redis）、Redis 不可达 → 503、失败率/P95/队列计数/SSE 计数。
import { ServiceUnavailableException } from '@nestjs/common';
import type { DataSource } from 'typeorm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { createWritingFixture, destroyWritingFixture, type WritingFixture } from '../../test/writing-fixture';
import { env } from '../config/env';
import { OpsService } from './ops.service';

const SSE_STUB = { stats: () => ({ open: 2, opened: 5, closed: 3 }) };
/** 07 T5.1：collab 段 runtime_flag_warnings 的来源替身；该段的口径与降级用例见同批 test PR */
const FLAGS_STUB = { countWarningsForSystem: async () => 0 };

describe('OpsService（真实 PostgreSQL + Redis）', () => {
  let fixture: WritingFixture;
  let service: OpsService;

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
  });
});
