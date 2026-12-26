import { randomUUID } from 'node:crypto';
import type { DataSource } from 'typeorm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDataSource } from '../src/database/data-source';
import { destroyTestDatabase, resetTestDatabase, testDatabaseUrl } from './test-database';
import { AiTaskEntity } from '../src/database/ai-task.entity';
import { AiTaskEventEntity } from '../src/database/ai-task-event.entity';
import { AiTaskRetentionService } from '../src/ai/ai-task-retention.service';

// 06 域批次 5（T5.3）· 保留清理 e2e（共享主测试库）
// 覆盖：只删终态且超保留期任务与事件、非终态不受影响、批量上限、幂等重跑删 0 行、
//       perRunLimit<=0 不执行。
let testDataSource: DataSource;

async function insertAuthor(): Promise<string> {
  const rows = (await testDataSource.query(
    `INSERT INTO authors (email, display_name, password_hash) VALUES ($1, 'T5', 'x') RETURNING id`,
    [`t5-${randomUUID()}@test.local`]
  )) as Array<{ id: string }>;
  return rows[0]!.id;
}

async function insertWork(authorId: string): Promise<string> {
  const workId = randomUUID();
  await testDataSource.query(
    `INSERT INTO works (id, author_id, title) VALUES ($1, $2, 'T5 作品')`,
    [workId, authorId]
  );
  return workId;
}

async function insertTask(
  authorId: string,
  workId: string,
  status: 'queued' | 'running' | 'succeeded' | 'failed' | 'cancelled',
  options: { promptTokens?: number; completionTokens?: number; createdAt?: Date } = {}
): Promise<string> {
  const taskId = randomUUID();
  await testDataSource.query(
    `INSERT INTO ai_tasks
       (id, idempotency_key, work_id, chapter_id, tool, status, base_version, event_seq, attempts,
        prompt_tokens, completion_tokens, model, created_by, created_at, input_summary)
     VALUES ($1, $2, $3, NULL, 'expand', $4, 1, 0, 0, $5, $6, $7, $8, $9, '{}'::jsonb)`,
    [
      taskId,
      `t5-${randomUUID()}`,
      workId,
      status,
      options.promptTokens ?? 0,
      options.completionTokens ?? 0,
      '',
      authorId,
      options.createdAt ?? new Date()
    ]
  );
  return taskId;
}

async function countTasks(): Promise<number> {
  const rows = (await testDataSource.query('SELECT COUNT(*)::int AS c FROM ai_tasks')) as Array<{ c: number }>;
  return rows[0]!.c;
}

async function countEvents(): Promise<number> {
  const rows = (await testDataSource.query('SELECT COUNT(*)::int AS c FROM ai_task_events')) as Array<{ c: number }>;
  return rows[0]!.c;
}

describe('AiTaskRetentionService（06 域批次 5 T5.3）', () => {
  beforeAll(async () => {
    testDataSource = createDataSource(testDatabaseUrl());
    await resetTestDatabase(testDataSource);
  }, 120_000);
  afterAll(async () => {
    await destroyTestDatabase(testDataSource);
  }, 60_000);

  it('只删终态且超保留期的任务与事件；非终态不受影响；幂等重跑删 0 行', async () => {
    const eventRepo = testDataSource.getRepository(AiTaskEventEntity);
    const taskRepo = testDataSource.getRepository(AiTaskEntity);
    const service = new AiTaskRetentionService(
      eventRepo,
      taskRepo,
      () => ({ eventRetentionDays: 0, taskRetentionDays: 0, batchSize: 2, perRunLimit: 10 })
    );
    const authorId = await insertAuthor();
    const workId = await insertWork(authorId);
    const oldDate = new Date('2026-12-01T10:00:00.000Z');
    const succeededTask = await insertTask(authorId, workId, 'succeeded', {
      promptTokens: 10, completionTokens: 5, createdAt: oldDate
    });
    const queuedTask = await insertTask(authorId, workId, 'queued', { promptTokens: 10, completionTokens: 5 });
    const beforeTasks = await countTasks();
    const beforeEvents = await countEvents();
    await testDataSource.query(
      `INSERT INTO ai_task_events (id, task_id, event_seq, type, payload, created_at)
       VALUES ($1, $2, 0, 'succeeded', '{}'::jsonb, $3)`,
      [randomUUID(), succeededTask, oldDate]
    );

    const result = await service.run();
    expect(result.tasksDeleted).toBe(1);
    expect(result.eventsDeleted).toBe(1);
    expect(await countTasks()).toBe(beforeTasks - 1);
    expect(await countEvents()).toBe(beforeEvents); // 事件插入 1 + 删 1 = 净 0

    // 幂等：再跑一轮删 0 行
    const second = await service.runIdempotent();
    expect(second.tasksDeleted).toBe(0);
    expect(second.eventsDeleted).toBe(0);

    // 非终态任务不受影响
    const remaining = (await testDataSource.query('SELECT id FROM ai_tasks WHERE id = $1', [queuedTask])) as Array<{ id: string }>;
    expect(remaining).toHaveLength(1);
  }, 60_000);

  it('perRunLimit <= 0 时不删除任何行', async () => {
    const service = new AiTaskRetentionService(
      testDataSource.getRepository(AiTaskEventEntity),
      testDataSource.getRepository(AiTaskEntity),
      () => ({ eventRetentionDays: 0, taskRetentionDays: 0, batchSize: 2, perRunLimit: 0 })
    );
    const before = await countTasks();
    const result = await service.run();
    expect(result.totalDeleted).toBe(0);
    expect(await countTasks()).toBe(before);
  }, 60_000);
});
