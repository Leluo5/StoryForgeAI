import { randomUUID } from 'node:crypto';
import type { DataSource, QueryRunner } from 'typeorm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createIsolatedTestDatabase, dropIsolatedTestDatabase, testDatabaseUrl } from '../../test/test-database';
import { createDataSource } from './data-source';
import { ChapterNavigation1762800001500 } from './migrations/1762800001500-chapter-navigation';

// M3c-9 T01 数据库级测试：章节导航迁移 1762800001500（需真实 PostgreSQL，待 CI 执行）
// 覆盖：up 加列（stage/word_target/updated_at、volumes.word_target）与 CHECK、复合索引；
//       存量章按默认值回填；非法阶段与负目标被拒；down 只回退本迁移新增项、存量行保留；再 up 可重建。
// 走隔离库（全新 DROP+migrate），与共用主测试库的其余文件互不影响（见 test-database.ts 说明）。

const ISOLATED_DB_NAME = 'storyforge_chapter_navigation_test';
const migration = new ChapterNavigation1762800001500();

let source: DataSource;
let qr: QueryRunner;
let workId: string;
let chapterId: string;

async function queryRows<T>(sql: string, params: unknown[] = []): Promise<T[]> {
  return (await qr.query(sql, params)) as T[];
}

async function columnMeta(table: string, column: string): Promise<{ is_nullable: string; column_default: string | null } | undefined> {
  const rows = await queryRows<{ is_nullable: string; column_default: string | null }>(
    `SELECT is_nullable, column_default FROM information_schema.columns
     WHERE table_schema = 'public' AND table_name = $1 AND column_name = $2`,
    [table, column]
  );
  return rows[0];
}

async function constraintExists(name: string): Promise<boolean> {
  const rows = await queryRows<{ exists: boolean }>(
    `SELECT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = $1) AS exists`,
    [name]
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

describe('M3c-9 T01 章节导航迁移 1762800001500', () => {
  beforeAll(async () => {
    // 防呆：确保 TEST_DATABASE_URL 指向测试库，避免误建/误删到开发库
    expect(testDatabaseUrl()).toMatch(/_test$/);
    const isolatedUrl = await createIsolatedTestDatabase(ISOLATED_DB_NAME);
    source = createDataSource(isolatedUrl);
    await source.initialize();
    await source.runMigrations(); // 空库全量 up（含本迁移）
    qr = source.createQueryRunner();

    const authorRows = await queryRows<{ id: string }>(
      `INSERT INTO authors (email, display_name, password_hash) VALUES ($1, 'M3c-9 T01', 'x') RETURNING id`,
      [`m3c9-t01-${randomUUID()}@test.local`]
    );
    const authorId = authorRows[0]!.id;
    workId = randomUUID();
    await queryRows(`INSERT INTO works (id, author_id, title) VALUES ($1, $2, '迁移测试作品')`, [workId, authorId]);
    const volumeId = randomUUID();
    await queryRows(
      `INSERT INTO volumes (id, work_id, title, position) VALUES ($1, $2, '第一卷', 0)`,
      [volumeId, workId]
    );
    chapterId = randomUUID();
    await queryRows(
      `INSERT INTO chapters (id, work_id, volume_id, title, position, document, content_hash)
       VALUES ($1, $2, $3, '第一章', 0, '{"type":"doc"}'::jsonb, repeat('a', 64))`,
      [chapterId, workId, volumeId]
    );
  }, 300_000);

  afterAll(async () => {
    if (qr) await qr.release();
    if (source?.isInitialized) await source.destroy();
    await dropIsolatedTestDatabase(ISOLATED_DB_NAME);
  }, 300_000);

  it('up：列、CHECK 与复合索引齐备，新列为 NOT NULL 且带默认值', async () => {
    const stage = await columnMeta('chapters', 'stage');
    expect(stage?.is_nullable).toBe('NO');
    expect(stage?.column_default).toContain('draft');
    expect((await columnMeta('chapters', 'word_target'))?.is_nullable).toBe('NO');
    expect((await columnMeta('chapters', 'updated_at'))?.is_nullable).toBe('NO');
    expect((await columnMeta('volumes', 'word_target'))?.is_nullable).toBe('NO');

    expect(await constraintExists('chapters_stage_check')).toBe(true);
    expect(await constraintExists('chapters_word_target_check')).toBe(true);
    expect(await constraintExists('volumes_word_target_check')).toBe(true);
    expect(await indexExists('idx_chapters_work_position')).toBe(true);
    expect(await indexExists('idx_revision_sets_chapter_status')).toBe(true);
    expect(await indexExists('idx_comment_threads_chapter_status')).toBe(true);
  });

  it('存量章按默认值回填为 draft / 0 / 非空编辑时间', async () => {
    const rows = await queryRows<{ stage: string; word_target: number; updated_at: Date | null }>(
      `SELECT stage, word_target, updated_at FROM chapters WHERE id = $1`,
      [chapterId]
    );
    expect(rows[0]?.stage).toBe('draft');
    expect(rows[0]?.word_target).toBe(0);
    expect(rows[0]?.updated_at).not.toBeNull();
  });

  it('CHECK 拒绝非法阶段与负目标', async () => {
    await expect(queryRows(`UPDATE chapters SET stage = 'publishing' WHERE id = $1`, [chapterId]))
      .rejects.toMatchObject({ code: '23514' });
    await expect(queryRows(`UPDATE chapters SET word_target = -1 WHERE id = $1`, [chapterId]))
      .rejects.toMatchObject({ code: '23514' });
  });

  it('down：只删除本迁移新增的列、约束与索引，存量行保留；再 up 可重建', async () => {
    await migration.down(qr);

    expect(await columnMeta('chapters', 'stage')).toBeUndefined();
    expect(await columnMeta('chapters', 'word_target')).toBeUndefined();
    expect(await columnMeta('chapters', 'updated_at')).toBeUndefined();
    expect(await columnMeta('volumes', 'word_target')).toBeUndefined();
    expect(await constraintExists('chapters_stage_check')).toBe(false);
    expect(await constraintExists('volumes_word_target_check')).toBe(false);
    expect(await indexExists('idx_chapters_work_position')).toBe(false);
    expect(await indexExists('idx_revision_sets_chapter_status')).toBe(false);
    expect(await indexExists('idx_comment_threads_chapter_status')).toBe(false);
    // 既有索引不受影响
    expect(await indexExists('idx_chapters_work')).toBe(true);
    expect(await indexExists('idx_todos_work')).toBe(true);

    const kept = await queryRows<{ count: string }>(`SELECT count(*)::text AS count FROM chapters WHERE work_id = $1`, [workId]);
    expect(kept[0]?.count).toBe('1');

    await migration.up(qr);
    expect((await columnMeta('chapters', 'stage'))?.column_default).toContain('draft');
    expect(await indexExists('idx_chapters_work_position')).toBe(true);
    const restored = await queryRows<{ stage: string; word_target: number }>(
      `SELECT stage, word_target FROM chapters WHERE id = $1`,
      [chapterId]
    );
    expect(restored[0]).toMatchObject({ stage: 'draft', word_target: 0 });
  });
});
