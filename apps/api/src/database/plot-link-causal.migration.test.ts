import { randomUUID } from 'node:crypto';
import type { DataSource, QueryRunner } from 'typeorm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  createIsolatedTestDatabase,
  dropIsolatedTestDatabase,
  testDatabaseUrl
} from '../../test/test-database';
import { createDataSource } from './data-source';
import { PlotLinkCausal1762800000200 } from './migrations/1762800000200-plot-link-causal';

// M3c-6 T10 数据库级测试：因果链连线类型迁移 1762800000200
// 覆盖：up 加列（可空）、CHECK 枚举、部分索引（WHERE causal_type IS NOT NULL）、
//       既有连线默认 NULL 不受影响、非法值被拒；down 可回滚且不改存量行、再 up 可重建。
// 走隔离库（全新 DROP+migrate），与共用主测试库的其余文件互不影响（见 test-database.ts 说明）。

const ISOLATED_DB_NAME = 'storyforge_plot_link_causal_test';
const migration = new PlotLinkCausal1762800000200();

let source: DataSource;
let qr: QueryRunner;

async function queryRows<T>(sql: string, params: unknown[] = []): Promise<T[]> {
  return (await qr.query(sql, params)) as T[];
}

async function insertAuthor(displayName: string): Promise<string> {
  const rows = await queryRows<{ id: string }>(
    `INSERT INTO authors (email, display_name, password_hash) VALUES ($1, $2, 'x') RETURNING id`,
    [`m3c6-t10-${randomUUID()}@test.local`, displayName]
  );
  const row = rows[0];
  if (!row) throw new Error('insertAuthor 未返回 id');
  return row.id;
}

async function insertWork(authorId: string, title: string): Promise<string> {
  const id = randomUUID();
  await queryRows(`INSERT INTO works (id, author_id, title) VALUES ($1, $2, $3)`, [id, authorId, title]);
  return id;
}

async function insertTree(workId: string, title: string): Promise<string> {
  const id = randomUUID();
  await queryRows(`INSERT INTO plot_trees (id, work_id, title) VALUES ($1, $2, $3)`, [id, workId, title]);
  return id;
}

async function insertNode(treeId: string, title: string): Promise<string> {
  const id = randomUUID();
  await queryRows(`INSERT INTO plot_nodes (id, tree_id, title) VALUES ($1, $2, $3)`, [id, treeId, title]);
  return id;
}

async function insertLink(treeId: string, sourceId: string, targetId: string, causalType?: string): Promise<string> {
  const id = randomUUID();
  if (causalType === undefined) {
    await queryRows(
      `INSERT INTO plot_links (id, tree_id, source_id, target_id, type)
       VALUES ($1, $2, $3, $4, 'linear')`,
      [id, treeId, sourceId, targetId]
    );
  } else {
    await queryRows(
      `INSERT INTO plot_links (id, tree_id, source_id, target_id, type, causal_type)
       VALUES ($1, $2, $3, $4, 'linear', $5)`,
      [id, treeId, sourceId, targetId, causalType]
    );
  }
  return id;
}

async function columnMeta(name: string): Promise<{ is_nullable: string } | undefined> {
  const rows = await queryRows<{ is_nullable: string }>(
    `SELECT is_nullable FROM information_schema.columns
     WHERE table_schema = 'public' AND table_name = 'plot_links' AND column_name = $1`,
    [name]
  );
  return rows[0];
}

async function constraintExists(name: string): Promise<boolean> {
  const rows = await queryRows<{ exists: boolean }>(
    `SELECT EXISTS (
       SELECT 1 FROM pg_constraint c
       JOIN pg_class t ON t.oid = c.conrelid
       JOIN pg_namespace n ON n.oid = t.relnamespace
       WHERE c.conname = $1 AND n.nspname = 'public'
     ) AS exists`,
    [name]
  );
  return rows[0]?.exists === true;
}

async function indexDefinition(name: string): Promise<string | undefined> {
  const rows = await queryRows<{ indexdef: string }>(
    `SELECT indexdef FROM pg_indexes WHERE schemaname = 'public' AND indexname = $1`,
    [name]
  );
  return rows[0]?.indexdef;
}

async function expectPgError(promise: Promise<unknown>, code: string): Promise<void> {
  await expect(promise).rejects.toMatchObject({ code });
}

describe('M3c-6 T10 因果链连线类型迁移 1762800000200', () => {
  let treeId: string;
  let sourceNodeId: string;
  let targetNodeId: string;
  let legacyLinkId: string;

  beforeAll(async () => {
    // 防呆：确保 TEST_DATABASE_URL 指向测试库，避免误建/误删到开发库
    expect(testDatabaseUrl()).toMatch(/_test$/);
    const isolatedUrl = await createIsolatedTestDatabase(ISOLATED_DB_NAME);
    source = createDataSource(isolatedUrl);
    await source.initialize();
    await source.runMigrations(); // 空库全量 up（含本迁移）
    qr = source.createQueryRunner();
    const authorId = await insertAuthor('m3c6-t10-owner');
    const workId = await insertWork(authorId, 'M3c-6 T10 测试作品');
    treeId = await insertTree(workId, '主线');
    sourceNodeId = await insertNode(treeId, '前因');
    targetNodeId = await insertNode(treeId, '后果');
    // 模拟迁移前的存量连线：不传 causal_type
    legacyLinkId = await insertLink(treeId, sourceNodeId, targetNodeId);
  }, 300_000);

  afterAll(async () => {
    if (qr) await qr.release();
    if (source?.isInitialized) await source.destroy();
    await dropIsolatedTestDatabase(ISOLATED_DB_NAME);
  }, 300_000);

  it('up：causal_type 列可空、CHECK 与部分索引均已建立', async () => {
    expect((await columnMeta('causal_type'))?.is_nullable).toBe('YES');
    expect(await constraintExists('ck_plot_link_causal_type')).toBe(true);
    const indexDef = await indexDefinition('idx_plot_links_causal');
    expect(indexDef).toBeDefined();
    expect(indexDef?.toLowerCase()).toContain('where');
    expect(indexDef?.toLowerCase()).toContain('causal_type is not null');
  });

  it('存量连线保持 NULL，不参与因果检查', async () => {
    const rows = await queryRows<{ causal_type: string | null }>(
      `SELECT causal_type FROM plot_links WHERE id = $1`,
      [legacyLinkId]
    );
    expect(rows[0]?.causal_type).toBeNull();
  });

  it('接受三种合法因果类型', async () => {
    // 每条连线使用独立节点对，避开 uq_plot_links_edge（同 source/target/type 唯一）
    for (const causalType of ['cause', 'precondition', 'block']) {
      const sourceId = await insertNode(treeId, `${causalType}-源`);
      const targetId = await insertNode(treeId, `${causalType}-目标`);
      await insertLink(treeId, sourceId, targetId, causalType);
    }
    const rows = await queryRows<{ causal_type: string }>(
      `SELECT causal_type FROM plot_links WHERE tree_id = $1 AND causal_type IS NOT NULL ORDER BY causal_type`,
      [treeId]
    );
    expect(rows.map((row) => row.causal_type)).toEqual(['block', 'cause', 'precondition']);
  });

  it('CHECK 拒绝非法因果类型', async () => {
    await expectPgError(
      queryRows(
        `INSERT INTO plot_links (id, tree_id, source_id, target_id, type, causal_type)
         VALUES ($1, $2, $3, $4, 'non_linear', 'because')`,
        [randomUUID(), treeId, sourceNodeId, targetNodeId]
      ),
      '23514'
    );
  });

  it('down：删除索引、约束与列，存量行保留；再 up 可重建', async () => {
    await migration.down(qr);
    expect(await columnMeta('causal_type')).toBeUndefined();
    expect(await constraintExists('ck_plot_link_causal_type')).toBe(false);
    expect(await indexDefinition('idx_plot_links_causal')).toBeUndefined();
    const rows = await queryRows<{ count: string }>(
      `SELECT count(*)::text AS count FROM plot_links WHERE tree_id = $1`,
      [treeId]
    );
    expect(rows[0]?.count).toBe('4');

    await migration.up(qr);
    expect((await columnMeta('causal_type'))?.is_nullable).toBe('YES');
    expect(await constraintExists('ck_plot_link_causal_type')).toBe(true);
    expect(await indexDefinition('idx_plot_links_causal')).toBeDefined();
    // 重建后旧行 causal_type 为 NULL，可继续写入合法值
    const legacy = await queryRows<{ causal_type: string | null }>(
      `SELECT causal_type FROM plot_links WHERE id = $1`,
      [legacyLinkId]
    );
    expect(legacy[0]?.causal_type).toBeNull();
    const newSource = await insertNode(treeId, '重建后源');
    const newTarget = await insertNode(treeId, '重建后目标');
    await insertLink(treeId, newSource, newTarget, 'cause');
  }, 60_000);
});
