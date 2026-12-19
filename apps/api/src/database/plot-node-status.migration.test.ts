import { randomUUID } from 'node:crypto';
import type { DataSource, QueryRunner } from 'typeorm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  createIsolatedTestDatabase,
  dropIsolatedTestDatabase,
  testDatabaseUrl
} from '../../test/test-database';
import { createDataSource } from './data-source';
import { PlotNodeStatus1762800000900 } from './migrations/1762800000900-plot-node-status';

// W17 T06 数据库级测试：节点状态迁移 1762800000900（技术方案 02 §2.3 / 03 §六）
// 覆盖：三列类型/非空/默认值、三条 CHECK、按 active/invalid 锚点回填 existing 节点、
// 手改列可空且不受回填影响、down 删列与约束、down/up 可逆并重新回填。
// 走隔离库（全新 DROP+migrate），与共用主测试库的其余文件互不影响。

const ISOLATED_DB_NAME = 'storyforge_plot_node_status_test';
const migration = new PlotNodeStatus1762800000900();

let source: DataSource;
let qr: QueryRunner;
let authorId: string;
let workId: string;
let treeId: string;
let chapterId: string;
let writtenNodeId: string;
let writingNodeId: string;
let unwrittenNodeId: string;

async function queryRows<T>(sql: string, params: unknown[] = []): Promise<T[]> {
  return (await qr.query(sql, params)) as T[];
}

async function columnInfo(column: string): Promise<{
  data_type: string;
  is_nullable: string;
  character_maximum_length: number | null;
  column_default: string | null;
} | null> {
  const rows = await queryRows<{
    data_type: string;
    is_nullable: string;
    character_maximum_length: number | null;
    column_default: string | null;
  }>(
    `SELECT data_type, is_nullable, character_maximum_length, column_default
       FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'plot_nodes' AND column_name = $1`,
    [column]
  );
  return rows[0] ?? null;
}

async function constraintExists(name: string): Promise<boolean> {
  const rows = await queryRows<{ exists: boolean }>(
    `SELECT EXISTS (
       SELECT 1 FROM pg_constraint c
       JOIN pg_class t ON t.oid = c.conrelid
       JOIN pg_namespace n ON n.oid = t.relnamespace
       WHERE c.conname = $1 AND n.nspname = 'public' AND t.relname = 'plot_nodes'
     ) AS exists`,
    [name]
  );
  return rows[0]?.exists === true;
}

async function statusRows(): Promise<
  Array<{ id: string; derived_status: string; manual_status: string | null; status_source: string }>
> {
  return queryRows(
    `SELECT id, derived_status, manual_status, status_source FROM plot_nodes ORDER BY title`
  );
}

async function expectPgError(promise: Promise<unknown>, code: string): Promise<void> {
  await expect(promise).rejects.toMatchObject({ code });
}

describe('W17 T06 节点状态迁移 1762800000900', () => {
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
    chapterId = randomUUID();
    writtenNodeId = randomUUID();
    writingNodeId = randomUUID();
    unwrittenNodeId = randomUUID();
    const volumeId = randomUUID();

    await queryRows(
      `INSERT INTO authors (id, email, display_name, password_hash) VALUES ($1, $2, 'W17 状态', 'x')`,
      [authorId, `w17-status-${authorId}@test.local`]
    );
    await queryRows(`INSERT INTO works (id, author_id, title) VALUES ($1, $2, '可观测性作品')`, [workId, authorId]);
    await queryRows(`INSERT INTO volumes (id, work_id, title, position) VALUES ($1, $2, '第一卷', 0)`, [
      volumeId,
      workId
    ]);
    await queryRows(
      `INSERT INTO chapters (id, work_id, volume_id, title, position, document, version, content_hash)
       VALUES ($1, $2, $3, '第一章', 0, '{"type":"doc","content":[]}'::jsonb, 1, 'x')`,
      [chapterId, workId, volumeId]
    );
    await queryRows(`INSERT INTO plot_trees (id, work_id, title) VALUES ($1, $2, '主线')`, [treeId, workId]);
    // 标题顺序：开端（有 active）→ 缠斗（active+invalid）→ 孤岛（无锚点）
    await queryRows(`INSERT INTO plot_nodes (id, tree_id, title) VALUES ($1, $2, '开端')`, [writtenNodeId, treeId]);
    await queryRows(`INSERT INTO plot_nodes (id, tree_id, title) VALUES ($1, $2, '缠斗')`, [writingNodeId, treeId]);
    await queryRows(`INSERT INTO plot_nodes (id, tree_id, title) VALUES ($1, $2, '孤岛')`, [unwrittenNodeId, treeId]);

    const insertAnchor = (nodeId: string, status: string, pid: string) =>
      queryRows(
        `INSERT INTO plot_node_text_anchors
           (id, work_id, tree_id, node_id, chapter_id, paragraph_pid, status, invalid_reason, created_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
        [
          randomUUID(),
          workId,
          treeId,
          nodeId,
          chapterId,
          pid,
          status,
          status === 'invalid' ? 'paragraph_missing' : null,
          authorId
        ]
      );
    await insertAnchor(writtenNodeId, 'active', 'p-written');
    await insertAnchor(writingNodeId, 'active', 'p-writing-active');
    await insertAnchor(writingNodeId, 'invalid', 'p-writing-invalid');
  }, 300_000);

  afterAll(async () => {
    if (qr) await qr.release();
    if (source?.isInitialized) await source.destroy();
    await dropIsolatedTestDatabase(ISOLATED_DB_NAME);
  }, 300_000);

  it('up：三列存在，类型、非空与默认值符合方案', async () => {
    expect(await columnInfo('derived_status')).toMatchObject({
      data_type: 'character varying',
      is_nullable: 'NO',
      character_maximum_length: 16
    });
    expect((await columnInfo('derived_status'))?.column_default).toContain("'unwritten'");
    expect(await columnInfo('manual_status')).toMatchObject({
      data_type: 'character varying',
      is_nullable: 'YES',
      character_maximum_length: 16
    });
    expect(await columnInfo('status_source')).toMatchObject({
      data_type: 'character varying',
      is_nullable: 'NO',
      character_maximum_length: 8
    });
    expect((await columnInfo('status_source'))?.column_default).toContain("'derived'");
  });

  it('up：三条 CHECK 齐全，非法状态与来源被拒绝', async () => {
    expect(await constraintExists('plot_nodes_derived_status_check')).toBe(true);
    expect(await constraintExists('plot_nodes_manual_status_check')).toBe(true);
    expect(await constraintExists('plot_nodes_status_source_check')).toBe(true);

    await expectPgError(
      queryRows(`UPDATE plot_nodes SET derived_status = 'bogus' WHERE id = $1`, [writtenNodeId]),
      '23514'
    );
    await expectPgError(
      queryRows(`UPDATE plot_nodes SET manual_status = 'bogus' WHERE id = $1`, [writtenNodeId]),
      '23514'
    );
    await expectPgError(
      queryRows(`UPDATE plot_nodes SET status_source = 'bogus' WHERE id = $1`, [writtenNodeId]),
      '23514'
    );
  });

  it('按锚点回填：active→written、active+invalid→writing、无锚点→unwritten', async () => {
    // 存量回填发生在 up 的 UPDATE 段；初始 runMigrations 早于夹具写入，这里重放 up 触发回填
    await migration.up(qr);
    const rows = await statusRows();
    expect(rows.find((row) => row.id === writtenNodeId)).toMatchObject({ derived_status: 'written' });
    expect(rows.find((row) => row.id === writingNodeId)).toMatchObject({ derived_status: 'writing' });
    expect(rows.find((row) => row.id === unwrittenNodeId)).toMatchObject({ derived_status: 'unwritten' });
  });

  it('手改优先：重复执行 up 只重算 derived_status，不清 manual_status', async () => {
    await queryRows(`UPDATE plot_nodes SET manual_status = 'finalized', status_source = 'manual' WHERE id = $1`, [
      unwrittenNodeId
    ]);
    // up 幂等重放：ADD COLUMN IF NOT EXISTS + CHECK 存在即跳过 + 回填 UPDATE
    await migration.up(qr);

    const node = (await statusRows()).find((row) => row.id === unwrittenNodeId)!;
    expect(node).toMatchObject({ derived_status: 'unwritten', manual_status: 'finalized', status_source: 'manual' });

    // 回填只写 derived_status：把有 active 锚点的节点改成错误值，重放后回到 written
    await queryRows(`UPDATE plot_nodes SET derived_status = 'unwritten' WHERE id = $1`, [writtenNodeId]);
    await migration.up(qr);
    const rows = await statusRows();
    expect(rows.find((row) => row.id === writtenNodeId)).toMatchObject({ derived_status: 'written' });
    expect(rows.find((row) => row.id === unwrittenNodeId)).toMatchObject({
      derived_status: 'unwritten',
      manual_status: 'finalized',
      status_source: 'manual'
    });
  }, 60_000);

  it('down → up 可逆：删列删约束后重建并重新回填', async () => {
    await migration.down(qr);
    expect(await columnInfo('derived_status')).toBeNull();
    expect(await columnInfo('manual_status')).toBeNull();
    expect(await columnInfo('status_source')).toBeNull();
    expect(await constraintExists('plot_nodes_derived_status_check')).toBe(false);
    expect(await constraintExists('plot_nodes_manual_status_check')).toBe(false);
    expect(await constraintExists('plot_nodes_status_source_check')).toBe(false);
    // 节点与锚点本身不随迁移回退删除
    const nodes = await queryRows<{ count: string }>(`SELECT count(*)::text AS count FROM plot_nodes`);
    expect(nodes[0]!.count).toBe('3');

    await migration.up(qr);
    expect(await columnInfo('derived_status')).toMatchObject({ is_nullable: 'NO' });
    expect(await constraintExists('plot_nodes_derived_status_check')).toBe(true);
    expect(await constraintExists('plot_nodes_manual_status_check')).toBe(true);
    expect(await constraintExists('plot_nodes_status_source_check')).toBe(true);

    const rows = await statusRows();
    expect(rows.find((row) => row.id === writtenNodeId)).toMatchObject({
      derived_status: 'written',
      manual_status: null,
      status_source: 'derived'
    });
    expect(rows.find((row) => row.id === writingNodeId)).toMatchObject({ derived_status: 'writing' });
    expect(rows.find((row) => row.id === unwrittenNodeId)).toMatchObject({ derived_status: 'unwritten' });
  }, 60_000);
});
