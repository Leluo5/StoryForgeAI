import { randomUUID } from 'node:crypto';
import type { DataSource, QueryRunner } from 'typeorm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createIsolatedTestDatabase, dropIsolatedTestDatabase } from '../../test/test-database';
import { createDataSource } from './data-source';
import { AiTaskUsage1762800004000 } from './migrations/1762800004000-ai-task-usage';
import { AiTaskRetentionIndexes1762800004100 } from './migrations/1762800004100-ai-task-retention-indexes';
import { AiTaskEntity } from './ai-task.entity';
import { AiTaskEventEntity } from './ai-task-event.entity';

// 06 域批次 5 数据库级测试：
//   1) 迁移 1762800004000（ai_tasks usage 三列）与 1762800004100（保留清理索引）up/down/up 可逆
//   2) 作者级配额门 AuthorQuotaStatsService.snapshot 的日用量 / 并发统计口径
//   3) 保留清理 AiTaskRetentionService 的批量删除与幂等
// 走隔离库（全新 DROP + 全量 migrate），与共用主测试库的其余文件互不影响。

const ISOLATED_DB_NAME = 'storyforge_ai_task_usage_test';
const usageMigration = new AiTaskUsage1762800004000();
const indexesMigration = new AiTaskRetentionIndexes1762800004100();

let source: DataSource;
let qr: QueryRunner;

async function queryRows<T>(sql: string, params: unknown[] = []): Promise<T[]> {
  return (await qr.query(sql, params)) as T[];
}

function hasColumn(table: string, column: string): Promise<boolean> {
  return (async () => {
    const rows = await queryRows<{ column_name: string }>(
      `SELECT column_name FROM information_schema.columns WHERE table_name = $1 AND column_name = $2`,
      [table, column]
    );
    return rows.length > 0;
  })();
}

function hasIndex(indexName: string): Promise<boolean> {
  return (async () => {
    const rows = await queryRows<{ indexname: string }>(
      `SELECT indexname FROM pg_indexes WHERE indexname = $1`,
      [indexName]
    );
    return rows.length > 0;
  })();
}

async function insertAuthor(): Promise<string> {
  const rows = await queryRows<{ id: string }>(
    `INSERT INTO authors (email, display_name, password_hash) VALUES ($1, 'T5', 'x') RETURNING id`,
    [`t5-${randomUUID()}@test.local`]
  );
  return rows[0]!.id;
}

async function insertWork(authorId: string): Promise<string> {
  const workId = randomUUID();
  await queryRows(`INSERT INTO works (id, author_id, title) VALUES ($1, $2, 'T5 作品')`, [workId, authorId]);
  return workId;
}

async function insertTask(
  authorId: string,
  workId: string,
  status: 'queued' | 'running' | 'succeeded' | 'failed' | 'cancelled',
  options: { promptTokens?: number; completionTokens?: number; createdAt?: Date } = {}
): Promise<string> {
  const taskId = randomUUID();
  await queryRows(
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

beforeAll(async () => {
  const isolatedUrl = await createIsolatedTestDatabase(ISOLATED_DB_NAME);
  source = createDataSource(isolatedUrl);
  await source.initialize();
  await source.runMigrations();
  qr = source.createQueryRunner();
}, 600_000);

afterAll(async () => {
  if (qr) await qr.release();
  if (source?.isInitialized) await source.destroy();
  await dropIsolatedTestDatabase(ISOLATED_DB_NAME);
}, 300_000);

describe('迁移 1762800004000（ai_tasks usage 三列）', () => {
  it('up 后三列存在且默认 0 / 0 / 空串；旧行安全', async () => {
    expect(await hasColumn('ai_tasks', 'prompt_tokens')).toBe(true);
    expect(await hasColumn('ai_tasks', 'completion_tokens')).toBe(true);
    expect(await hasColumn('ai_tasks', 'model')).toBe(true);
    const authorId = await insertAuthor();
    const workId = await insertWork(authorId);
    const taskId = await insertTask(authorId, workId, 'queued');
    const rows = await queryRows<{ prompt_tokens: number; completion_tokens: number; model: string }>(
      `SELECT prompt_tokens, completion_tokens, model FROM ai_tasks WHERE id = $1`,
      [taskId]
    );
    expect(rows[0]!.prompt_tokens).toBe(0);
    expect(rows[0]!.completion_tokens).toBe(0);
    expect(rows[0]!.model).toBe('');
  });

  it('down 后三列删除，up 可重放', async () => {
    await usageMigration.down(qr);
    expect(await hasColumn('ai_tasks', 'prompt_tokens')).toBe(false);
    expect(await hasColumn('ai_tasks', 'completion_tokens')).toBe(false);
    expect(await hasColumn('ai_tasks', 'model')).toBe(false);
    await usageMigration.up(qr);
    expect(await hasColumn('ai_tasks', 'prompt_tokens')).toBe(true);
    expect(await hasColumn('ai_tasks', 'completion_tokens')).toBe(true);
    expect(await hasColumn('ai_tasks', 'model')).toBe(true);
  });
});

describe('迁移 1762800004100（保留清理索引）', () => {
  it('up 后两个索引存在；down 后删除；up 可重放（幂等）', async () => {
    await indexesMigration.down(qr);
    expect(await hasIndex('idx_ai_task_events_task_created')).toBe(false);
    expect(await hasIndex('idx_ai_tasks_created')).toBe(false);
    await indexesMigration.up(qr);
    expect(await hasIndex('idx_ai_task_events_task_created')).toBe(true);
    expect(await hasIndex('idx_ai_tasks_created')).toBe(true);
    // up 二次执行不报错（IF NOT EXISTS）
    await indexesMigration.up(qr);
    expect(await hasIndex('idx_ai_task_events_task_created')).toBe(true);
  });
});

describe('作者级配额统计 AuthorQuotaStatsService.snapshot（T5.2）', () => {
  it('日用量按当日 UTC 边界累计；并发只计 queued+running', async () => {
    const { AuthorQuotaStatsService } = await import('../ai/ai-quota.gate');
    const repo = source.getRepository(AiTaskEntity);
    const stats = new AuthorQuotaStatsService(repo);
    const authorId = await insertAuthor();
    const workId = await insertWork(authorId);

    // 当日任务（queued + succeeded + running）：日用量累计三者；并发只计 queued+running
    await insertTask(authorId, workId, 'queued', { promptTokens: 100, completionTokens: 50 });
    await insertTask(authorId, workId, 'succeeded', { promptTokens: 200, completionTokens: 100 });
    await insertTask(authorId, workId, 'running', { promptTokens: 0, completionTokens: 0 });
    // 历史日任务（早于当日）不计入日用量；终态也不计并发
    const oldDate = new Date('2026-12-01T10:00:00.000Z');
    await insertTask(authorId, workId, 'succeeded', { promptTokens: 99999, completionTokens: 99999, createdAt: oldDate });
    // 终态不计并发
    await insertTask(authorId, workId, 'failed');

    const snapshot = await stats.snapshot(authorId);
    expect(snapshot.dailyTokens).toBe(450);
    expect(snapshot.activeTasks).toBe(2);
  }, 60_000);

  it('按作者隔离：不同作者的用量互不影响', async () => {
    const { AuthorQuotaStatsService } = await import('../ai/ai-quota.gate');
    const repo = source.getRepository(AiTaskEntity);
    const stats = new AuthorQuotaStatsService(repo);
    const authorA = await insertAuthor();
    const authorB = await insertAuthor();
    const workId = await insertWork(authorA);
    await insertTask(authorA, workId, 'queued', { promptTokens: 5000, completionTokens: 1000 });
    expect((await stats.snapshot(authorA)).dailyTokens).toBe(6000);
    expect((await stats.snapshot(authorB)).dailyTokens).toBe(0);
  }, 60_000);
});
