import { randomUUID } from 'node:crypto';
import type { DataSource, QueryRunner } from 'typeorm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  createIsolatedTestDatabase,
  dropIsolatedTestDatabase,
  testDatabaseUrl
} from '../../test/test-database';
import { createDataSource } from './data-source';
import { PlotDeriveForks1762800000700 } from './migrations/1762800000700-plot-derive-forks';

// W17 T01 数据库级测试：分叉推衍迁移 1762800000700（技术方案 02 §2.1 / 03 §六）
// 覆盖：表与列类型/默认值、四个外键与三条 CHECK、唯一索引与查询索引、
// 每步序号唯一/序号 1–3/五态/ready 必须有正文的数据库兜底、会话级联、down/up 可逆。
// 走隔离库（全新 DROP+migrate），与共用主测试库的其余文件互不影响。

const ISOLATED_DB_NAME = 'storyforge_plot_derive_forks_test';
const migration = new PlotDeriveForks1762800000700();

let source: DataSource;
let qr: QueryRunner;
let authorId: string;
let workId: string;
let treeId: string;
let nodeId: string;
let sessionId: string;
let stepId: string;

async function queryRows<T>(sql: string, params: unknown[] = []): Promise<T[]> {
  return (await qr.query(sql, params)) as T[];
}

async function tableExists(name: string): Promise<boolean> {
  const rows = await queryRows<{ exists: boolean }>(`SELECT to_regclass($1) IS NOT NULL AS exists`, [`public.${name}`]);
  return rows[0]?.exists === true;
}

async function columnInfo(): Promise<
  Array<{ column_name: string; data_type: string; is_nullable: string; column_default: string | null }>
> {
  return queryRows(
    `SELECT column_name, data_type, is_nullable, column_default
       FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'plot_derive_forks'`
  );
}

async function constraintExists(name: string): Promise<boolean> {
  const rows = await queryRows<{ exists: boolean }>(
    `SELECT EXISTS (
       SELECT 1 FROM pg_constraint c
       JOIN pg_class t ON t.oid = c.conrelid
       JOIN pg_namespace n ON n.oid = t.relnamespace
       WHERE c.conname = $1 AND n.nspname = 'public' AND t.relname = 'plot_derive_forks'
     ) AS exists`,
    [name]
  );
  return rows[0]?.exists === true;
}

async function indexDefinition(name: string): Promise<string | null> {
  const rows = await queryRows<{ indexdef: string }>(
    `SELECT indexdef FROM pg_indexes
      WHERE schemaname = 'public' AND tablename = 'plot_derive_forks' AND indexname = $1`,
    [name]
  );
  return rows[0]?.indexdef ?? null;
}

async function expectPgError(promise: Promise<unknown>, code: string): Promise<void> {
  await expect(promise).rejects.toMatchObject({ code });
}

async function insertFork(
  overrides: {
    fork_index?: number;
    status?: string;
    result_content?: string | null;
  } = {},
  owner: { sessionId?: string; stepId?: string } = {}
): Promise<string> {
  const id = randomUUID();
  await queryRows(
    `INSERT INTO plot_derive_forks
       (id, session_id, parent_step_id, fork_index, fork_label, status, result_content, created_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
    [
      id,
      owner.sessionId ?? sessionId,
      owner.stepId ?? stepId,
      overrides.fork_index ?? 1,
      '分叉 A',
      overrides.status ?? 'draft',
      overrides.result_content ?? null,
      authorId
    ]
  );
  return id;
}

// 级联用例使用独立会话，避免删除共享会话后影响其他用例（顺序无关）
async function seedExtraSession(): Promise<{ sessionId: string; stepId: string }> {
  const extraSessionId = randomUUID();
  const extraStepId = randomUUID();
  await queryRows(
    `INSERT INTO derivation_sessions (id, work_id, tree_id, start_node_id, place, background)
     VALUES ($1, $2, $3, $4, '临江城', '级联用例')`,
    [extraSessionId, workId, treeId, nodeId]
  );
  await queryRows(`INSERT INTO derivation_steps (id, session_id, step_no, content) VALUES ($1, $2, 1, '级联步骤')`, [
    extraStepId,
    extraSessionId
  ]);
  return { sessionId: extraSessionId, stepId: extraStepId };
}

describe('W17 T01 分叉推衍迁移 1762800000700', () => {
  beforeAll(async () => {
    expect(testDatabaseUrl()).toMatch(/_test$/);
    const isolatedUrl = await createIsolatedTestDatabase(ISOLATED_DB_NAME);
    source = createDataSource(isolatedUrl);
    await source.initialize();
    await source.runMigrations();
    qr = source.createQueryRunner();

    authorId = randomUUID();
    workId = randomUUID();
    treeId = randomUUID();
    nodeId = randomUUID();
    sessionId = randomUUID();
    stepId = randomUUID();

    await queryRows(
      `INSERT INTO authors (id, email, display_name, password_hash) VALUES ($1, $2, 'W17 分叉', 'x')`,
      [authorId, `w17-fork-${authorId}@test.local`]
    );
    await queryRows(`INSERT INTO works (id, author_id, title) VALUES ($1, $2, '分叉作品')`, [workId, authorId]);
    await queryRows(`INSERT INTO plot_trees (id, work_id, title) VALUES ($1, $2, '主线')`, [treeId, workId]);
    await queryRows(`INSERT INTO plot_nodes (id, tree_id, title) VALUES ($1, $2, '起点')`, [nodeId, treeId]);
    await queryRows(
      `INSERT INTO derivation_sessions (id, work_id, tree_id, start_node_id, place, background)
       VALUES ($1, $2, $3, $4, '临江城', '雨季追查失踪案')`,
      [sessionId, workId, treeId, nodeId]
    );
    await queryRows(`INSERT INTO derivation_steps (id, session_id, step_no, content) VALUES ($1, $2, 1, '第 1 步')`, [
      stepId,
      sessionId
    ]);
  }, 300_000);

  afterAll(async () => {
    if (qr) await qr.release();
    if (source?.isInitialized) await source.destroy();
    await dropIsolatedTestDatabase(ISOLATED_DB_NAME);
  }, 300_000);

  it('up：表与 18 列存在，关键列类型、非空与默认值正确', async () => {
    expect(await tableExists('plot_derive_forks')).toBe(true);
    const columns = await columnInfo();
    expect(columns).toHaveLength(18);

    const byName = new Map(columns.map((column) => [column.column_name, column]));
    expect(byName.get('id')).toMatchObject({ data_type: 'uuid', is_nullable: 'NO' });
    expect(byName.get('session_id')).toMatchObject({ data_type: 'uuid', is_nullable: 'NO' });
    expect(byName.get('parent_step_id')).toMatchObject({ data_type: 'uuid', is_nullable: 'NO' });
    expect(byName.get('fork_index')).toMatchObject({ data_type: 'integer', is_nullable: 'NO' });
    expect(byName.get('fork_label')).toMatchObject({ data_type: 'character varying', is_nullable: 'NO' });
    expect(byName.get('status')).toMatchObject({ data_type: 'character varying', is_nullable: 'NO' });
    expect(byName.get('status')?.column_default).toContain("'draft'");
    expect(byName.get('result_content')).toMatchObject({ data_type: 'text', is_nullable: 'YES' });
    expect(byName.get('result_event')).toMatchObject({ data_type: 'jsonb', is_nullable: 'YES' });
    expect(byName.get('result_new_characters')?.column_default).toContain("'[]'::jsonb");
    expect(byName.get('result_branches')?.column_default).toContain("'[]'::jsonb");
    expect(byName.get('last_error')).toMatchObject({ data_type: 'jsonb', is_nullable: 'YES' });
    expect(byName.get('adopted_node_id')).toMatchObject({ data_type: 'uuid', is_nullable: 'YES' });
    expect(byName.get('adopted_branch_id')).toMatchObject({ data_type: 'uuid', is_nullable: 'YES' });
    expect(byName.get('adopted_at')).toMatchObject({ data_type: 'timestamp with time zone', is_nullable: 'YES' });
    expect(byName.get('created_by')).toMatchObject({ data_type: 'uuid', is_nullable: 'NO' });
    expect(byName.get('created_at')?.column_default).toContain('now()');
    expect(byName.get('updated_at')?.column_default).toContain('now()');
  });

  it('up：四个外键与三条 CHECK 齐全，唯一索引与查询索引命中', async () => {
    expect(await constraintExists('fk_plot_fork_session')).toBe(true);
    expect(await constraintExists('fk_plot_fork_parent_step')).toBe(true);
    expect(await constraintExists('fk_plot_fork_task')).toBe(true);
    expect(await constraintExists('fk_plot_fork_adopted_node')).toBe(true);
    expect(await constraintExists('ck_plot_fork_index')).toBe(true);
    expect(await constraintExists('ck_plot_fork_status')).toBe(true);
    expect(await constraintExists('ck_plot_fork_ready_result')).toBe(true);

    const uniqueIndex = await indexDefinition('uq_plot_fork_step_index');
    expect(uniqueIndex).toContain('UNIQUE');
    expect(uniqueIndex).toContain('(parent_step_id, fork_index)');
    expect(await indexDefinition('idx_plot_fork_session')).toContain('(session_id, created_at)');
  });

  it('数据库兜底：每步序号唯一、序号 1–3、五态、ready 必须有正文', async () => {
    const first = await insertFork({ fork_index: 1 });
    expect(first).toBeTruthy();

    const duplicate = insertFork({ fork_index: 1 });
    await expectPgError(duplicate, '23505');

    await expectPgError(insertFork({ fork_index: 4 }), '23514');
    await expectPgError(insertFork({ fork_index: 2, status: 'unknown' }), '23514');
    await expectPgError(insertFork({ fork_index: 3, status: 'ready' }), '23514');
    await expect(insertFork({ fork_index: 2, status: 'ready', result_content: '分叉正文' })).resolves.toBeTruthy();
  });

  it('会话级联：删除会话同时清理该会话分叉', async () => {
    const extra = await seedExtraSession();
    await insertFork({ fork_index: 1, status: 'ready', result_content: '级联正文' }, extra);

    const before = await queryRows<{ count: string }>(
      `SELECT count(*)::text AS count FROM plot_derive_forks WHERE session_id = $1`,
      [extra.sessionId]
    );
    expect(before[0]!.count).toBe('1');

    await queryRows(`DELETE FROM derivation_sessions WHERE id = $1`, [extra.sessionId]);

    const after = await queryRows<{ count: string }>(
      `SELECT count(*)::text AS count FROM plot_derive_forks WHERE session_id = $1`,
      [extra.sessionId]
    );
    expect(after[0]!.count).toBe('0');
    const steps = await queryRows<{ count: string }>(
      `SELECT count(*)::text AS count FROM derivation_steps WHERE session_id = $1`,
      [extra.sessionId]
    );
    // 步骤随会话级联（父步骤 FK 为 CASCADE），与分叉迁移无关；确认没有残留孤儿行
    expect(steps[0]!.count).toBe('0');
  });

  it('down → up 可逆：删表后重建，约束与索引完整恢复', async () => {
    await migration.down(qr);
    expect(await tableExists('plot_derive_forks')).toBe(false);
    expect(await indexDefinition('uq_plot_fork_step_index')).toBeNull();
    // 弹出步骤仍在线性结构上，回退分叉表不触碰 derivation_steps
    expect(await tableExists('derivation_steps')).toBe(true);

    await migration.up(qr);
    expect(await tableExists('plot_derive_forks')).toBe(true);
    expect(await columnInfo()).toHaveLength(18);
    expect(await constraintExists('fk_plot_fork_session')).toBe(true);
    expect(await constraintExists('ck_plot_fork_ready_result')).toBe(true);
    expect(await indexDefinition('uq_plot_fork_step_index')).toContain('UNIQUE');
    expect(await indexDefinition('idx_plot_fork_session')).toContain('(session_id, created_at)');
  }, 60_000);
});
