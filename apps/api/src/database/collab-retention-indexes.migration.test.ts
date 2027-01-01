import type { DataSource, QueryRunner } from 'typeorm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createIsolatedTestDatabase, dropIsolatedTestDatabase, testDatabaseUrl } from '../../test/test-database';
import { createDataSource } from './data-source';
import { CollabRetentionIndexes1762800004500 } from './migrations/1762800004500-collab-retention-indexes';

// 07 协作与治理批次 4 T4.2：协作保留期清理索引迁移 1762800004500 的数据库级 up / down / up 回执。
// 只增删三个索引，不动任何列与数据；走隔离库，与其余测试文件互不影响。

const ISOLATED_DB_NAME = 'storyforge_collab_retention_indexes_test';
const migration = new CollabRetentionIndexes1762800004500();

const INDEXES = [
  ['audit_logs', 'idx_audit_logs_created'],
  ['notifications', 'idx_notifications_read_created'],
  ['version_snapshots', 'idx_version_snapshots_chapter_type_version']
] as const;

let source: DataSource;
let qr: QueryRunner;

async function indexDef(table: string, index: string): Promise<string | undefined> {
  const rows = (await qr.query(
    'SELECT indexdef FROM pg_indexes WHERE schemaname = $1 AND tablename = $2 AND indexname = $3',
    ['public', table, index]
  )) as { indexdef: string }[];
  return rows[0]?.indexdef;
}

async function existingIndexes(): Promise<string[]> {
  const names: string[] = [];
  for (const [table, index] of INDEXES) {
    if ((await indexDef(table, index)) !== undefined) names.push(index);
  }
  return names;
}

/** 三张表的行数（down 前后对账，证明只动索引不动数据） */
async function tableCounts(): Promise<{ audit_logs: number; notifications: number; version_snapshots: number }> {
  const audit = (await qr.query('SELECT count(*)::int AS count FROM audit_logs')) as { count: number }[];
  const notifications = (await qr.query('SELECT count(*)::int AS count FROM notifications')) as { count: number }[];
  const snapshots = (await qr.query('SELECT count(*)::int AS count FROM version_snapshots')) as { count: number }[];
  return { audit_logs: audit[0]!.count, notifications: notifications[0]!.count, version_snapshots: snapshots[0]!.count };
}

describe('批次 4 T4.2 协作保留期清理索引迁移 1762800004500', () => {
  beforeAll(async () => {
    expect(testDatabaseUrl()).toMatch(/_test$/);
    const isolatedUrl = await createIsolatedTestDatabase(ISOLATED_DB_NAME);
    source = createDataSource(isolatedUrl);
    await source.initialize();
    await source.runMigrations();
    // 回退到迁移前：1762800004500 之后又新增了迁移（chapter-changes-created-index 等），而 undoLastMigration
    // 一次只回退一个，故循环回退直到本迁移的三个索引消失，不依赖「本迁移是注册表最后一条」这一脆弱假设。
    // 上限 24 只是防失控护栏，不按当前注册表条数取值——新增迁移不应再改这里。
    qr = source.createQueryRunner();
    for (let attempt = 0; attempt < 24 && (await existingIndexes()).length > 0; attempt += 1) {
      await source.undoLastMigration();
    }
    expect(await existingIndexes()).toEqual([]);
    await migration.up(qr);
  }, 300_000);

  afterAll(async () => {
    if (qr) await qr.release();
    if (source?.isInitialized) await source.destroy();
    await dropIsolatedTestDatabase(ISOLATED_DB_NAME);
  }, 300_000);

  it('up：三个索引存在，列序与规格一致', async () => {
    expect(await existingIndexes()).toEqual(INDEXES.map(([, index]) => index));
    expect(await indexDef('audit_logs', 'idx_audit_logs_created')).toMatch(/\(created_at\)/);
    expect(await indexDef('notifications', 'idx_notifications_read_created')).toMatch(/\(read_at, created_at\)/);
    expect(await indexDef('version_snapshots', 'idx_version_snapshots_chapter_type_version')).toMatch(
      /\(chapter_id, change_type, version_no DESC\)/
    );
  });

  it('up 幂等可重跑', async () => {
    await migration.up(qr);
    expect(await existingIndexes()).toHaveLength(3);
  });

  it('down：只删三个索引，表与行数不变', async () => {
    const before = await tableCounts();
    await migration.down(qr);
    expect(await existingIndexes()).toEqual([]);
    // 既有索引（idx_version_snapshots_chapter / idx_audit_logs_work_created 等）不受影响
    expect(await indexDef('version_snapshots', 'idx_version_snapshots_chapter')).toBeDefined();
    expect(await indexDef('audit_logs', 'idx_audit_logs_work_created')).toBeDefined();
    expect(await tableCounts()).toEqual(before);
  });

  it('再 up：三个索引重建', async () => {
    await migration.up(qr);
    expect(await existingIndexes()).toHaveLength(3);
  });
});
