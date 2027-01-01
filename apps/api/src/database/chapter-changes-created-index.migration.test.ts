import type { DataSource, QueryRunner } from 'typeorm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createIsolatedTestDatabase, dropIsolatedTestDatabase, testDatabaseUrl } from '../../test/test-database';
import { createDataSource } from './data-source';
import { ChapterChangesCreatedIndex1762800004600 } from './migrations/1762800004600-chapter-changes-created-index';

// 07 协作与治理批次 5 T5.1：chapter_changes(created_at) 索引迁移 1762800004600 的数据库级 up / down / up 回执。
// 只增删一个索引，不动任何列与数据；走隔离库，与其余测试文件互不影响。

const ISOLATED_DB_NAME = 'storyforge_chapter_changes_created_index_test';
const INDEX_NAME = 'idx_chapter_changes_created';
const migration = new ChapterChangesCreatedIndex1762800004600();

let source: DataSource;
let qr: QueryRunner;

async function indexDef(index: string): Promise<string | undefined> {
  const rows = (await qr.query(
    'SELECT indexdef FROM pg_indexes WHERE schemaname = $1 AND tablename = $2 AND indexname = $3',
    ['public', 'chapter_changes', index]
  )) as { indexdef: string }[];
  return rows[0]?.indexdef;
}

/** 行数对账（down 前后），证明只动索引不动数据 */
async function tableCounts(): Promise<{ chapter_changes: number; chapters: number }> {
  const changes = (await qr.query('SELECT count(*)::int AS count FROM chapter_changes')) as { count: number }[];
  const chapters = (await qr.query('SELECT count(*)::int AS count FROM chapters')) as { count: number }[];
  return { chapter_changes: changes[0]!.count, chapters: chapters[0]!.count };
}

describe('批次 5 T5.1 chapter_changes(created_at) 索引迁移 1762800004600', () => {
  beforeAll(async () => {
    expect(testDatabaseUrl()).toMatch(/_test$/);
    const isolatedUrl = await createIsolatedTestDatabase(ISOLATED_DB_NAME);
    source = createDataSource(isolatedUrl);
    await source.initialize();
    await source.runMigrations();

    // 回退到迁移前：undoLastMigration 一次只回退一个，循环回退直到本索引消失，
    // 不依赖「1762800004600 是注册表最后一条」这一脆弱假设。
    // 上限 24 只是防失控护栏，不按当前注册表条数取值——新增迁移不应再改这里。
    qr = source.createQueryRunner();
    for (let attempt = 0; attempt < 24 && (await indexDef(INDEX_NAME)) !== undefined; attempt += 1) {
      await source.undoLastMigration();
    }
    expect(await indexDef(INDEX_NAME)).toBeUndefined();
    await migration.up(qr);
  }, 300_000);

  afterAll(async () => {
    if (qr) await qr.release();
    if (source?.isInitialized) await source.destroy();
    await dropIsolatedTestDatabase(ISOLATED_DB_NAME);
  }, 300_000);

  it('up：索引存在且列为 created_at', async () => {
    expect(await indexDef(INDEX_NAME)).toMatch(/ON public\.chapter_changes USING btree \(created_at\)/);
  });

  it('up 幂等可重跑', async () => {
    await migration.up(qr);
    expect(await indexDef(INDEX_NAME)).toBeDefined();
  });

  it('down：只删本索引，既有唯一约束与行数不变', async () => {
    const before = await tableCounts();
    await migration.down(qr);
    expect(await indexDef(INDEX_NAME)).toBeUndefined();
    expect(await indexDef('uq_chapter_client_sequence')).toBeDefined();
    expect(await indexDef('uq_chapter_change_id')).toBeDefined();
    expect(await tableCounts()).toEqual(before);
  });

  it('再 up：索引重建', async () => {
    await migration.up(qr);
    expect(await indexDef(INDEX_NAME)).toMatch(/\(created_at\)/);
  });
});
