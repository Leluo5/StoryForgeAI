import { randomUUID } from 'node:crypto';
import type { DataSource, QueryRunner } from 'typeorm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  createIsolatedTestDatabase,
  dropIsolatedTestDatabase,
  testDatabaseUrl
} from '../../test/test-database';
import { createDataSource } from './data-source';
import { PlotTemplateApply1762800000400 } from './migrations/1762800000400-plot-template-apply';

// M3c-6 T18 数据库级测试：节拍表落树迁移 1762800000400
// 覆盖：两条 CHECK 扩展（source='template' / origin='template'）、旧值仍可用、
//       非法值拒绝、down 在存在 template 存量时拒绝（B-13）、清理后 down/up 可逆。

const ISOLATED_DB_NAME = 'storyforge_plot_template_test';
const migration = new PlotTemplateApply1762800000400();

let source: DataSource;
let qr: QueryRunner;

async function queryRows<T>(sql: string, params: unknown[] = []): Promise<T[]> {
  return (await qr.query(sql, params)) as T[];
}

async function insertWork(): Promise<string> {
  const authorId = randomUUID();
  await queryRows(`INSERT INTO authors (id, email, display_name, password_hash) VALUES ($1, $2, 'T18', 'x')`, [
    authorId,
    `m3c6-t18-${authorId}@test.local`
  ]);
  const workId = randomUUID();
  await queryRows(`INSERT INTO works (id, author_id, title) VALUES ($1, $2, 'T18 作品')`, [workId, authorId]);
  return workId;
}

async function insertTree(workId: string): Promise<string> {
  const treeId = randomUUID();
  await queryRows(
    `INSERT INTO plot_trees (id, work_id, title, source, schema_version, version)
     VALUES ($1, $2, '主线', 'manual', 1, 1)`,
    [treeId, workId]
  );
  return treeId;
}

async function insertNode(treeId: string, origin: string): Promise<void> {
  await queryRows(
    `INSERT INTO plot_nodes (id, tree_id, title, origin) VALUES ($1, $2, '节点', $3)`,
    [randomUUID(), treeId, origin]
  );
}

async function insertDraft(workId: string, source: string): Promise<string> {
  const draftId = randomUUID();
  await queryRows(
    `INSERT INTO plot_generation_drafts (id, work_id, source, input_text) VALUES ($1, $2, $3, 'x')`,
    [draftId, workId, source]
  );
  return draftId;
}

describe('M3c-6 T18 节拍表落树迁移 1762800000400', () => {
  let workId: string;
  let treeId: string;

  beforeAll(async () => {
    expect(testDatabaseUrl()).toMatch(/_test$/);
    const isolatedUrl = await createIsolatedTestDatabase(ISOLATED_DB_NAME);
    source = createDataSource(isolatedUrl);
    await source.initialize();
    await source.runMigrations();
    qr = source.createQueryRunner();
    workId = await insertWork();
    treeId = await insertTree(workId);
  }, 300_000);

  afterAll(async () => {
    if (qr) await qr.release();
    if (source?.isInitialized) await source.destroy();
    await dropIsolatedTestDatabase(ISOLATED_DB_NAME);
  }, 300_000);

  it('up：草稿 source 与节点 origin 均接受 template，旧值仍可用', async () => {
    await insertDraft(workId, 'template');
    await insertDraft(workId, 'outline');
    await insertNode(treeId, 'template');
    await insertNode(treeId, 'manual');
    const drafts = await queryRows<{ source: string }>(`SELECT source FROM plot_generation_drafts WHERE work_id = $1`, [
      workId
    ]);
    expect(drafts.map((row) => row.source).sort()).toEqual(['outline', 'template']);
  });

  it('up：非法 source / origin 仍被 CHECK 拒绝', async () => {
    await expect(insertDraft(workId, 'unknown')).rejects.toMatchObject({ code: '23514' });
    await expect(insertNode(treeId, 'unknown')).rejects.toMatchObject({ code: '23514' });
  });

  it('down：存在 template 存量时拒绝并提示（B-13）', async () => {
    await expect(migration.down(qr)).rejects.toMatchObject({
      message: expect.stringContaining('PLOT_TEMPLATE_DOWN')
    });
  });

  it('down：清理 template 存量后可回滚，旧 CHECK 恢复', async () => {
    await queryRows(`UPDATE plot_generation_drafts SET source = 'outline' WHERE source = 'template'`);
    await queryRows(`UPDATE plot_nodes SET origin = 'manual' WHERE origin = 'template'`);
    await migration.down(qr);
    await expect(insertDraft(workId, 'template')).rejects.toMatchObject({ code: '23514' });
    await expect(insertNode(treeId, 'template')).rejects.toMatchObject({ code: '23514' });
  });

  it('up：再次执行恢复 template 支持', async () => {
    await migration.up(qr);
    await insertDraft(workId, 'template');
    await insertNode(treeId, 'template');
    const rows = await queryRows<{ count: string }>(
      `SELECT count(*)::text AS count FROM plot_generation_drafts WHERE source = 'template'`
    );
    expect(Number(rows[0]?.count)).toBeGreaterThanOrEqual(1);
  });
});
