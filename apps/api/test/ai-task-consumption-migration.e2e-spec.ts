import { randomUUID } from 'node:crypto';
import type { DataSource } from 'typeorm';
import { createDataSource } from '../src/database/data-source';
import { AiTaskConsumption1762800003300 } from '../src/database/migrations/1762800003300-ai-task-consumption';
import {
  clearAuthTables,
  createIsolatedTestDatabase,
  destroyTestDatabase,
  dropIsolatedTestDatabase,
  resetTestDatabase
} from './test-database';

// D-3 B2 门禁：ai_tasks 消费列迁移 up/down 对称、约束/部分索引命中、已接受任务回填。
describe('D-3 B2 ai_tasks consumption migration', () => {
  const isolatedName = 'storyforge_d3_b2_consumption_test';
  let dataSource: DataSource;

  beforeAll(async () => {
    const url = await createIsolatedTestDatabase(isolatedName);
    dataSource = createDataSource(url);
    await resetTestDatabase(dataSource);
  }, 300_000);

  afterEach(async () => {
    await clearAuthTables(dataSource);
  });

  afterAll(async () => {
    await destroyTestDatabase(dataSource);
    await dropIsolatedTestDatabase(isolatedName);
  }, 300_000);

  async function columns(): Promise<Array<{ column_name: string; data_type: string; is_nullable: string }>> {
    return dataSource.query(
      `SELECT column_name, data_type, is_nullable
       FROM information_schema.columns
       WHERE table_name = 'ai_tasks' AND column_name IN ('consumed_at','consume_action')
       ORDER BY column_name`
    );
  }

  /** 回滚被测迁移（只执行该迁移的 down 并删其迁移记录，等价 undoLastMigration 作用于本迁移） */
  async function rollbackConsumptionMigration(): Promise<void> {
    const migration = new AiTaskConsumption1762800003300();
    const runner = dataSource.createQueryRunner();
    await runner.connect();
    try {
      await migration.down(runner);
      await dataSource.query('DELETE FROM migrations WHERE name = $1', [migration.name]);
    } finally {
      await runner.release();
    }
  }

  async function seedTaskWithRevision(params: {
    status: string;
    operations: Array<Record<string, unknown>>;
    taskStatus?: string;
    consumedAt?: string | null;
  }): Promise<{ taskId: string; revisionSetId: string }> {
    const authorId = randomUUID();
    const workId = randomUUID();
    const volumeId = randomUUID();
    const chapterId = randomUUID();
    const taskId = randomUUID();
    const revisionSetId = randomUUID();

    await dataSource.query(
      `INSERT INTO authors (id, email, display_name, password_hash)
       VALUES ($1, $2, 'D-3 B2 Author', 'hash')`,
      [authorId, `d3b2-${authorId}@example.com`]
    );
    await dataSource.query(
      `INSERT INTO works (id, author_id, title) VALUES ($1, $2, 'D-3 B2')`,
      [workId, authorId]
    );
    await dataSource.query(
      `INSERT INTO volumes (id, work_id, title, position) VALUES ($1, $2, '卷一', 0)`,
      [volumeId, workId]
    );
    await dataSource.query(
      `INSERT INTO chapters (id, work_id, volume_id, title, position, document, content_hash)
       VALUES ($1, $2, $3, '第一章', 0, '{"type":"doc","content":[]}', repeat('a', 64))`,
      [chapterId, workId, volumeId]
    );
    await dataSource.query(
      `INSERT INTO revision_sets (id, chapter_id, base_version, actor_type, actor_id, operations, status, ai_set)
       VALUES ($1, $2, 0, 'ai', $3, $4::jsonb, $5, true)`,
      [revisionSetId, chapterId, taskId, JSON.stringify(params.operations), params.status]
    );
    await dataSource.query(
      `INSERT INTO ai_tasks (
         id, idempotency_key, work_id, chapter_id, scope, tool, input_summary,
         base_version, status, result_revision_set_id, created_by, consumed_at, consume_action
       )
       VALUES ($1, $2, $3, $4, 'editor', 'selection_rewrite', '{}'::jsonb, 0, $5, $6, $7, $8, $9)`,
      [
        taskId,
        `d3b2-${taskId}`,
        workId,
        chapterId,
        params.taskStatus ?? 'succeeded',
        revisionSetId,
        authorId,
        params.consumedAt ?? null,
        params.consumedAt ? 'accept' : null
      ]
    );
    return { taskId, revisionSetId };
  }

  it('up: adds nullable consumed_at/consume_action with contract CHECK and unconsumed partial index', async () => {
    const added = await columns();
    expect(added.map((row) => row.column_name)).toEqual(['consume_action', 'consumed_at']);
    const consumedAt = added.find((row) => row.column_name === 'consumed_at')!;
    const consumeAction = added.find((row) => row.column_name === 'consume_action')!;
    expect(consumedAt.data_type).toBe('timestamp with time zone');
    expect(consumedAt.is_nullable).toBe('YES');
    expect(consumeAction.data_type).toBe('character varying');
    expect(consumeAction.is_nullable).toBe('YES');

    const checks: Array<{ pg_get_constraintdef: string }> = await dataSource.query(
      `SELECT pg_get_constraintdef(oid) AS pg_get_constraintdef
       FROM pg_constraint
       WHERE conrelid = 'ai_tasks'::regclass AND conname = 'ai_tasks_consume_action_check'`
    );
    const def = checks.map((row) => row.pg_get_constraintdef).join(';');
    for (const action of ['accept', 'dismiss', 'reject_via_panel']) {
      expect(def).toContain(action);
    }

    const indexes: Array<{ indexdef: string }> = await dataSource.query(
      `SELECT indexdef FROM pg_indexes WHERE tablename = 'ai_tasks' AND indexname = 'idx_ai_tasks_unconsumed'`
    );
    expect(indexes).toHaveLength(1);
    expect(indexes[0]!.indexdef).toContain('consumed_at IS NULL');
  });

  it('rejects a consume_action outside the contract domain', async () => {
    const { taskId } = await seedTaskWithRevision({
      status: 'resolved',
      operations: [{ index: 0, step: {}, status: 'accepted' }],
      consumedAt: '2026-12-22T00:00:00Z'
    });
    await expect(
      dataSource.query('UPDATE ai_tasks SET consume_action = $2 WHERE id = $1', [taskId, 'panel_bind'])
    ).rejects.toThrow(/ai_tasks_consume_action_check/);
  });

  it('down/up: backfills tasks whose revision set already accepted, leaves pending sets unconsumed', async () => {
    const accepted = await seedTaskWithRevision({
      status: 'resolved',
      operations: [{ index: 0, step: {}, status: 'accepted', candidate_id: randomUUID() }]
    });
    const partially = await seedTaskWithRevision({
      status: 'partially_resolved',
      operations: [
        { index: 0, step: {}, status: 'accepted' },
        { index: 1, step: {}, status: 'pending' }
      ]
    });
    const pending = await seedTaskWithRevision({
      status: 'pending',
      operations: [{ index: 0, step: {}, status: 'pending' }]
    });

    // 回滚列（数据行保留）后再 up，验证回填 SQL
    await rollbackConsumptionMigration();
    expect(await columns()).toHaveLength(0);

    await dataSource.runMigrations();
    const rows: Array<{ id: string; consumed_at: Date | null; consume_action: string | null }> =
      await dataSource.query(
        'SELECT id, consumed_at, consume_action FROM ai_tasks WHERE id IN ($1, $2, $3)',
        [accepted.taskId, partially.taskId, pending.taskId]
      );
    const byId = new Map(rows.map((row) => [row.id, row]));
    expect(byId.get(accepted.taskId)!.consume_action).toBe('accept');
    expect(byId.get(accepted.taskId)!.consumed_at).not.toBeNull();
    expect(byId.get(partially.taskId)!.consume_action).toBe('accept');
    expect(byId.get(partially.taskId)!.consumed_at).not.toBeNull();
    // 未有接受操作的修订集不回填（仍可被接受）
    expect(byId.get(pending.taskId)!.consumed_at).toBeNull();
    expect(byId.get(pending.taskId)!.consume_action).toBeNull();

    // 回填幂等：再次执行 up 不改变既有消费时间
    const before = byId.get(accepted.taskId)!.consumed_at!;
    await rollbackConsumptionMigration();
    await dataSource.runMigrations();
    const [after] = await dataSource.query(
      'SELECT consumed_at FROM ai_tasks WHERE id = $1',
      [accepted.taskId]
    );
    expect(new Date(after.consumed_at).toISOString()).toBe(new Date(before).toISOString());
  });
});
