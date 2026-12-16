import { randomUUID } from 'node:crypto';
import type { DataSource } from 'typeorm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createIsolatedTestDatabase, dropIsolatedTestDatabase, testDatabaseUrl } from './test-database';
import { createDataSource } from '../src/database/data-source';

// M3c-9 T09 迁移上下跑复核（需真实 PostgreSQL，待 CI 执行）
// 真源：02-技术方案 §6.2「迁移可回滚」；03-任务规划 T09。
// 与 T01 的 chapter-navigation.migration.test.ts 互补：那边直接调用 migration.up/down 验证 DDL 细节，
// 这里走 TypeORM 迁移运行器（runMigrations → undoLastMigration → runMigrations），确认迁移在真实
// 迁移链中可被正确识别、回退与重放，且存量数据在回退/重放后不丢。
// 说明：1762800001500-chapter-navigation 是当前迁移链最后一条，undoLastMigration 回退的即本迁移。
const MIGRATION_NAME = 'ChapterNavigation1762800001500';
const ISOLATED_DB_NAME = 'storyforge_chapter_nav_roundtrip_test';

let source: DataSource;
const workId = randomUUID();
const volumeId = randomUUID();
const chapterId = randomUUID();

async function columns(): Promise<string[]> {
  const rows = (await source.query(
    `SELECT column_name FROM information_schema.columns
     WHERE table_schema = 'public' AND table_name = 'chapters' AND column_name = ANY($1::varchar[])`,
    [['stage', 'word_target', 'updated_at']]
  )) as Array<{ column_name: string }>;
  return rows.map((row) => row.column_name).sort();
}

async function volumeColumns(): Promise<string[]> {
  const rows = (await source.query(
    `SELECT column_name FROM information_schema.columns
     WHERE table_schema = 'public' AND table_name = 'volumes' AND column_name = 'word_target'`
  )) as Array<{ column_name: string }>;
  return rows.map((row) => row.column_name);
}

async function indexExists(indexName: string): Promise<boolean> {
  const rows = (await source.query(
    `SELECT 1 FROM pg_indexes WHERE schemaname = 'public' AND indexname = $1`,
    [indexName]
  )) as unknown[];
  return rows.length === 1;
}

async function seedRows(): Promise<void> {
  const authorId = randomUUID();
  await source.query(
    `INSERT INTO authors (id, email, display_name, password_hash) VALUES ($1, $2, '迁移复核', 'x')`,
    [authorId, `roundtrip-${randomUUID()}@example.com`]
  );
  await source.query(
    `INSERT INTO works (id, author_id, title, description) VALUES ($1, $2, '回滚作品', '')`,
    [workId, authorId]
  );
  await source.query(
    `INSERT INTO volumes (id, work_id, title, position) VALUES ($1, $2, '第一卷', 0)`,
    [volumeId, workId]
  );
  await source.query(
    `INSERT INTO chapters (id, work_id, volume_id, title, position, document, version, content_hash)
     VALUES ($1, $2, $3, '第一章', 0, '{"type":"doc","content":[{"type":"paragraph","content":[{"type":"text","text":"存证"}]}]}'::jsonb, 1, $4)`,
    [chapterId, workId, volumeId, '0'.repeat(64)]
  );
}

describe('chapter navigation migration round trip (M3c-9 T09, real PostgreSQL)', () => {
  beforeEach(async () => {
    const url = await createIsolatedTestDatabase(ISOLATED_DB_NAME);
    source = createDataSource(url);
    if (!source.isInitialized) await source.initialize();
    await source.runMigrations();
    await source.query('DELETE FROM chapters');
    await source.query('DELETE FROM volumes');
    await source.query('DELETE FROM works');
    await seedRows();
  });

  afterEach(async () => {
    if (source?.isInitialized) await source.destroy();
    await dropIsolatedTestDatabase(ISOLATED_DB_NAME);
  });

  it('迁移链末位为本迁移，up 后目标列与索引齐备', async () => {
    const applied = await source.query('SELECT name FROM migrations ORDER BY id DESC LIMIT 1') as Array<{ name: string }>;
    expect(applied[0]?.name).toBe(MIGRATION_NAME);
    expect(await columns()).toEqual(['stage', 'updated_at', 'word_target']);
    expect(await volumeColumns()).toEqual(['word_target']);
    expect(await indexExists('idx_chapters_work_position')).toBe(true);
    // 存量行按默认值回填
    const rows = (await source.query(
      'SELECT stage, word_target FROM chapters WHERE id = $1',
      [chapterId]
    )) as Array<{ stage: string; word_target: number }>;
    expect(rows[0]).toMatchObject({ stage: 'draft', word_target: 0 });
  });

  it('undoLastMigration 回退本迁移：只移除本迁移新增项，存量数据保留', async () => {
    await source.undoLastMigration();

    expect(await columns()).toEqual([]);
    expect(await volumeColumns()).toEqual([]);
    expect(await indexExists('idx_chapters_work_position')).toBe(false);
    // 存量作品/卷/章仍在（回退只动列与索引）
    const rows = (await source.query(
      `SELECT c.title, v.title AS volume_title FROM chapters c JOIN volumes v ON v.id = c.volume_id WHERE c.id = $1`,
      [chapterId]
    )) as Array<{ title: string; volume_title: string }>;
    expect(rows[0]).toMatchObject({ title: '第一章', volume_title: '第一卷' });
    const remaining = (await source.query('SELECT name FROM migrations ORDER BY id DESC LIMIT 1')) as Array<{ name: string }>;
    expect(remaining[0]?.name).not.toBe(MIGRATION_NAME);
  });

  it('回退后重放：列与索引重建、存量行仍按默认值可用、CHECK 生效', async () => {
    await source.undoLastMigration();
    await source.runMigrations();

    expect(await columns()).toEqual(['stage', 'updated_at', 'word_target']);
    expect(await indexExists('idx_chapters_work_position')).toBe(true);
    const rows = (await source.query(
      'SELECT stage, word_target FROM chapters WHERE id = $1',
      [chapterId]
    )) as Array<{ stage: string; word_target: number }>;
    expect(rows[0]).toMatchObject({ stage: 'draft', word_target: 0 });

    await expect(
      source.query('UPDATE chapters SET stage = $2 WHERE id = $1', [chapterId, 'publishing'])
    ).rejects.toThrow();
  });
});
