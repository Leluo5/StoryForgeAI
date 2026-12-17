import { randomUUID } from 'node:crypto';
import type { DataSource, QueryRunner } from 'typeorm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createIsolatedTestDatabase, dropIsolatedTestDatabase, testDatabaseUrl } from '../../test/test-database';
import { createDataSource } from './data-source';
import { PlotAnchorLifecycle1762800001800 } from './migrations/1762800001800-plot-anchor-lifecycle';
import { ChapterDraftOrigins1762800001900 } from './migrations/1762800001900-chapter-draft-origins';
import { WorkBackups1762800002000 } from './migrations/1762800002000-work-backups';

// W25b 数据库级测试：锚点生命周期 1800 / 草稿来源 1900 / 作品备份 2000
// 覆盖：up 建列建表与索引、约束（枚举 CHECK / 部分唯一 / 数值 CHECK）、down 回滚、再 up 重建。

const ISOLATED_DB_NAME = 'storyforge_w25b_test';
const anchorMigration = new PlotAnchorLifecycle1762800001800();
const draftMigration = new ChapterDraftOrigins1762800001900();
const backupMigration = new WorkBackups1762800002000();

let source: DataSource;
let qr: QueryRunner;

async function queryRows<T>(sql: string, params: unknown[] = []): Promise<T[]> {
  return (await qr.query(sql, params)) as T[];
}

async function tableExists(name: string): Promise<boolean> {
  const rows = await queryRows<{ exists: boolean }>(
    `SELECT EXISTS (
       SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = $1
     ) AS exists`,
    [name]
  );
  return rows[0]?.exists === true;
}

async function columnExists(table: string, column: string): Promise<boolean> {
  const rows = await queryRows<{ exists: boolean }>(
    `SELECT EXISTS (
       SELECT 1 FROM information_schema.columns
       WHERE table_schema = 'public' AND table_name = $1 AND column_name = $2
     ) AS exists`,
    [table, column]
  );
  return rows[0]?.exists === true;
}

async function indexExists(name: string): Promise<boolean> {
  const rows = await queryRows<{ exists: boolean }>(
    `SELECT EXISTS (SELECT 1 FROM pg_indexes WHERE schemaname = 'public' AND indexname = $1) AS exists`,
    [name]
  );
  return rows[0]?.exists === true;
}

async function constraintExists(name: string): Promise<boolean> {
  const rows = await queryRows<{ exists: boolean }>(
    `SELECT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = $1) AS exists`,
    [name]
  );
  return rows[0]?.exists === true;
}

async function expectPgError(promise: Promise<unknown>, code: string): Promise<void> {
  await expect(promise).rejects.toMatchObject({ code });
}

describe('W25b 迁移 1800/1900/2000', () => {
  let authorId: string;
  let workId: string;
  let chapterId: string;
  let treeId: string;

  beforeAll(async () => {
    expect(testDatabaseUrl()).toMatch(/_test$/);
    const isolatedUrl = await createIsolatedTestDatabase(ISOLATED_DB_NAME);
    source = createDataSource(isolatedUrl);
    await source.initialize();
    await source.runMigrations();
    qr = source.createQueryRunner();
    const author = await queryRows<{ id: string }>(
      `INSERT INTO authors (email, display_name, password_hash)
       VALUES ($1, 'w25b-owner', 'x') RETURNING id`,
      [`w25b-${randomUUID()}@test.local`]
    );
    authorId = author[0]!.id;
    workId = randomUUID();
    await queryRows(`INSERT INTO works (id, author_id, title) VALUES ($1, $2, 'W25b 测试作品')`, [workId, authorId]);
    const volumeId = randomUUID();
    await queryRows(`INSERT INTO volumes (id, work_id, title, position) VALUES ($1, $2, '卷一', 0)`, [volumeId, workId]);
    chapterId = randomUUID();
    await queryRows(
      `INSERT INTO chapters (id, work_id, volume_id, title, position, document, content_hash)
       VALUES ($1, $2, $3, '第一章', 0, '{}'::jsonb, $4)`,
      [chapterId, workId, volumeId, 'a'.repeat(64)]
    );
    treeId = randomUUID();
    await queryRows(
      `INSERT INTO plot_trees (id, work_id, title, source, schema_version, version)
       VALUES ($1, $2, '主线', 'manual', 2, 1)`,
      [treeId, workId]
    );
  }, 300_000);

  afterAll(async () => {
    if (qr) await qr.release();
    if (source?.isInitialized) await source.destroy();
    await dropIsolatedTestDatabase(ISOLATED_DB_NAME);
  }, 300_000);

  it('up：锚点三列、事件表与索引、草稿来源表、备份表均建立', async () => {
    for (const column of ['invalidated_at', 'last_verified_at', 'verified_chapter_version']) {
      expect(await columnExists('plot_node_text_anchors', column)).toBe(true);
    }
    expect(await tableExists('plot_anchor_events')).toBe(true);
    expect(await tableExists('chapter_draft_origins')).toBe(true);
    expect(await tableExists('work_backups')).toBe(true);
    expect(await indexExists('idx_plot_anchor_events_anchor')).toBe(true);
    expect(await indexExists('idx_plot_anchor_events_work_action')).toBe(true);
    expect(await indexExists('idx_pnta_work_status')).toBe(true);
    expect(await indexExists('uq_chapter_draft_origins_current')).toBe(true);
    expect(await indexExists('idx_work_backups_work_created')).toBe(true);
    expect(await constraintExists('ck_plot_anchor_event_action')).toBe(true);
    expect(await constraintExists('ck_chapter_draft_origin_source')).toBe(true);
    expect(await constraintExists('ck_work_backup_status')).toBe(true);
  });

  it('约束：事件动作/原因枚举、草稿部分唯一、备份状态与大小 CHECK', async () => {
    const nodeId = randomUUID();
    await queryRows(
      `INSERT INTO plot_nodes (id, tree_id, title, content, attributes, position_x, position_y, origin, sibling_order)
       VALUES ($1, $2, '节点', '', '{}'::jsonb, 0, 0, 'manual', 0)`,
      [nodeId, treeId]
    );
    const anchorId = randomUUID();
    await queryRows(
      `INSERT INTO plot_node_text_anchors (
         id, work_id, tree_id, node_id, chapter_id, paragraph_pid, excerpt, status, source, created_by
       ) VALUES ($1, $2, $3, $4, $5, 'p1', '', 'active', 'manual', $6)`,
      [anchorId, workId, treeId, nodeId, chapterId, authorId]
    );
    await queryRows(
      `INSERT INTO plot_anchor_events (id, anchor_id, work_id, action, chapter_id, chapter_version, actor_id)
       VALUES ($1, $2, $3, 'validate', $4, 0, $5)`,
      [randomUUID(), anchorId, workId, chapterId, authorId]
    );
    await expectPgError(
      queryRows(
        `INSERT INTO plot_anchor_events (id, anchor_id, work_id, action, chapter_id, chapter_version, actor_id)
         VALUES ($1, $2, $3, 'delete', $4, 0, $5)`,
        [randomUUID(), anchorId, workId, chapterId, authorId]
      ),
      '23514'
    );
    await expectPgError(
      queryRows(
        `INSERT INTO plot_anchor_events (id, anchor_id, work_id, action, chapter_id, chapter_version, reason, actor_id)
         VALUES ($1, $2, $3, 'invalidate', $4, 0, 'other', $5)`,
        [randomUUID(), anchorId, workId, chapterId, authorId]
      ),
      '23514'
    );

    const insertOrigin = (pid: string, superseded: boolean) =>
      queryRows(
        `INSERT INTO chapter_draft_origins (id, work_id, chapter_id, paragraph_pid, source_type, from_version, to_version, superseded_at)
         VALUES ($1, $2, $3, $4, 'manual', 0, 1, $5)`,
        [randomUUID(), workId, chapterId, pid, superseded ? new Date() : null]
      );
    await insertOrigin('p1', false);
    await expectPgError(insertOrigin('p1', false), '23505');
    await insertOrigin('p1', true);
    await expectPgError(
      queryRows(
        `INSERT INTO chapter_draft_origins (id, work_id, chapter_id, paragraph_pid, source_type, from_version, to_version)
         VALUES ($1, $2, $3, 'p2', 'ai', 0, 1)`,
        [randomUUID(), workId, chapterId]
      ),
      '23514'
    );

    await queryRows(
      `INSERT INTO work_backups (id, work_id, status, schema_version, created_by, expires_at)
       VALUES ($1, $2, 'queued', '1', $3, now() + interval '30 days')`,
      [randomUUID(), workId, authorId]
    );
    await expectPgError(
      queryRows(
        `INSERT INTO work_backups (id, work_id, status, schema_version, created_by, expires_at)
         VALUES ($1, $2, 'done', '1', $3, now() + interval '30 days')`,
        [randomUUID(), workId, authorId]
      ),
      '23514'
    );
    await expectPgError(
      queryRows(
        `INSERT INTO work_backups (id, work_id, status, schema_version, size_bytes, created_by, expires_at)
         VALUES ($1, $2, 'queued', '1', -1, $3, now() + interval '30 days')`,
        [randomUUID(), workId, authorId]
      ),
      '23514'
    );
  });

  it('down → up → down → up 可重复执行且不报错', async () => {
    await backupMigration.down(qr);
    await draftMigration.down(qr);
    await anchorMigration.down(qr);
    expect(await tableExists('work_backups')).toBe(false);
    expect(await tableExists('chapter_draft_origins')).toBe(false);
    expect(await tableExists('plot_anchor_events')).toBe(false);
    expect(await columnExists('plot_node_text_anchors', 'invalidated_at')).toBe(false);

    await anchorMigration.up(qr);
    await draftMigration.up(qr);
    await backupMigration.up(qr);
    expect(await tableExists('plot_anchor_events')).toBe(true);
    expect(await tableExists('chapter_draft_origins')).toBe(true);
    expect(await tableExists('work_backups')).toBe(true);

    await anchorMigration.down(qr);
    expect(await tableExists('plot_anchor_events')).toBe(false);
    await anchorMigration.up(qr);
    expect(await tableExists('plot_anchor_events')).toBe(true);
  }, 60_000);
});
