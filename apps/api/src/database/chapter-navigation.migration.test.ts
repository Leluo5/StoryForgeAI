import { randomUUID } from 'node:crypto';
import type { DataSource, QueryRunner } from 'typeorm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createIsolatedTestDatabase, dropIsolatedTestDatabase, testDatabaseUrl } from '../../test/test-database';
import { createDataSource } from './data-source';
import { ChapterNavigationMeta1762800001500 } from './migrations/1762800001500-chapter-navigation-meta';
import { ChapterNavigationVolumeTarget1762800001600 } from './migrations/1762800001600-chapter-navigation-volume-target';

// W21 / M3c-9 T01 数据库级测试：章节导航迁移 1762800001500（元信息）与 1762800001600（卷目标与索引）
// 覆盖：两迁移的加列（stage / word_target / last_edited_at / search_text、volumes.word_target）与三处 CHECK；
//       导航聚合所需三个索引；存量章回填（默认值与 search_text 抽取）；非法阶段与负目标被拒；
//       down 只回退本迁移新增项、存量行保留；再 up 可重建并重新回填。
// 走隔离库（全新 DROP+migrate），与共用主测试库的其余文件互不影响（见 test-database.ts 说明）。

const ISOLATED_DB_NAME = 'storyforge_chapter_navigation_meta_test';
const metaMigration = new ChapterNavigationMeta1762800001500();
const volumeTargetMigration = new ChapterNavigationVolumeTarget1762800001600();

let source: DataSource;
let qr: QueryRunner;
let workId: string;
let chapterId: string;

async function queryRows<T>(sql: string, params: unknown[] = []): Promise<T[]> {
  return (await qr.query(sql, params)) as T[];
}

async function columnMeta(
  table: string,
  column: string
): Promise<{ is_nullable: string; column_default: string | null } | undefined> {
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

describe('M3c-9 T01 章节导航迁移 1762800001500 / 1762800001600', () => {
  beforeAll(async () => {
    // 防呆：确保 TEST_DATABASE_URL 指向测试库，避免误建/误删到开发库
    expect(testDatabaseUrl()).toMatch(/_test$/);
    const isolatedUrl = await createIsolatedTestDatabase(ISOLATED_DB_NAME);
    source = createDataSource(isolatedUrl);
    await source.initialize();
    await source.runMigrations(); // 空库全量 up（含本两条迁移）
    qr = source.createQueryRunner();

    const authorRows = await queryRows<{ id: string }>(
      `INSERT INTO authors (email, display_name, password_hash) VALUES ($1, '导航迁移', 'x') RETURNING id`,
      [`chapter-nav-${randomUUID()}@test.local`]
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
    // 两段正文用于验证 search_text 回填（段落之间以空格归一）
    await queryRows(
      `INSERT INTO chapters (id, work_id, volume_id, title, position, document, content_hash)
       VALUES ($1, $2, $3, '第一章', 0,
         '{"type":"doc","content":[{"type":"paragraph","content":[{"type":"text","text":"雨夜推门"}]},{"type":"paragraph","content":[{"type":"text","text":"灯影摇晃"}]}]}'::jsonb,
         repeat('a', 64))`,
      [chapterId, workId, volumeId]
    );
  }, 300_000);

  afterAll(async () => {
    if (qr) await qr.release();
    if (source?.isInitialized) await source.destroy();
    await dropIsolatedTestDatabase(ISOLATED_DB_NAME);
  }, 300_000);

  it('up：列、CHECK 与导航索引齐备，新列为 NOT NULL 且带默认值', async () => {
    const stage = await columnMeta('chapters', 'stage');
    expect(stage?.is_nullable).toBe('NO');
    expect(stage?.column_default).toContain('draft');
    expect((await columnMeta('chapters', 'word_target'))?.is_nullable).toBe('NO');
    // last_edited_at 为可空列，由迁移回填后在业务写入时维护
    expect((await columnMeta('chapters', 'last_edited_at'))?.is_nullable).toBe('YES');
    expect((await columnMeta('chapters', 'search_text'))?.is_nullable).toBe('NO');
    expect((await columnMeta('volumes', 'word_target'))?.is_nullable).toBe('NO');

    expect(await constraintExists('chapters_stage_check')).toBe(true);
    expect(await constraintExists('chapters_word_target_check')).toBe(true);
    expect(await constraintExists('volumes_word_target_check')).toBe(true);
    expect(await indexExists('idx_chapters_work_position')).toBe(true);
    expect(await indexExists('idx_revision_sets_chapter_status')).toBe(true);
    expect(await indexExists('idx_comment_threads_chapter_status')).toBe(true);
    expect(await indexExists('idx_todos_chapter_status')).toBe(true);
  });

  it('存量章按默认值回填，search_text 由正文抽取、last_edited_at 非空', async () => {
    // 夹具在 runMigrations 之后写入，这里重放两条迁移的 up 触发回填（up 幂等）
    await metaMigration.up(qr);
    await volumeTargetMigration.up(qr);

    const rows = await queryRows<{
      stage: string;
      word_target: number;
      last_edited_at: Date | null;
      search_text: string;
    }>(`SELECT stage, word_target, last_edited_at, search_text FROM chapters WHERE id = $1`, [chapterId]);
    expect(rows[0]?.stage).toBe('draft');
    expect(rows[0]?.word_target).toBe(0);
    expect(rows[0]?.last_edited_at).not.toBeNull();
    expect(rows[0]?.search_text).toBe('雨夜推门\n灯影摇晃');
  });

  it('CHECK 拒绝非法阶段与负目标', async () => {
    await expect(queryRows(`UPDATE chapters SET stage = 'publishing' WHERE id = $1`, [chapterId]))
      .rejects.toMatchObject({ code: '23514' });
    await expect(queryRows(`UPDATE chapters SET word_target = -1 WHERE id = $1`, [chapterId]))
      .rejects.toMatchObject({ code: '23514' });
    await expect(queryRows(`UPDATE volumes SET word_target = -1 WHERE work_id = $1`, [workId]))
      .rejects.toMatchObject({ code: '23514' });
  });

  it('down：只删除本迁移新增的列、约束与索引，存量行保留；再 up 可重建', async () => {
    await volumeTargetMigration.down(qr);
    expect(await columnMeta('volumes', 'word_target')).toBeUndefined();
    expect(await constraintExists('volumes_word_target_check')).toBe(false);
    expect(await indexExists('idx_chapters_work_position')).toBe(false);

    await metaMigration.down(qr);
    expect(await columnMeta('chapters', 'stage')).toBeUndefined();
    expect(await columnMeta('chapters', 'word_target')).toBeUndefined();
    expect(await columnMeta('chapters', 'last_edited_at')).toBeUndefined();
    expect(await columnMeta('chapters', 'search_text')).toBeUndefined();
    expect(await constraintExists('chapters_stage_check')).toBe(false);
    expect(await constraintExists('chapters_word_target_check')).toBe(false);
    expect(await indexExists('idx_revision_sets_chapter_status')).toBe(false);
    expect(await indexExists('idx_comment_threads_chapter_status')).toBe(false);
    expect(await indexExists('idx_todos_chapter_status')).toBe(false);
    // 既有索引不受影响
    expect(await indexExists('idx_chapters_work')).toBe(true);
    expect(await indexExists('idx_todos_work')).toBe(true);

    const kept = await queryRows<{ count: string }>(
      `SELECT count(*)::text AS count FROM chapters WHERE work_id = $1`,
      [workId]
    );
    expect(kept[0]?.count).toBe('1');

    await metaMigration.up(qr);
    await volumeTargetMigration.up(qr);
    expect((await columnMeta('chapters', 'stage'))?.column_default).toContain('draft');
    expect(await indexExists('idx_chapters_work_position')).toBe(true);
    expect(await indexExists('idx_todos_chapter_status')).toBe(true);
    const restored = await queryRows<{ stage: string; word_target: number; last_edited_at: Date | null }>(
      `SELECT stage, word_target, last_edited_at FROM chapters WHERE id = $1`,
      [chapterId]
    );
    expect(restored[0]).toMatchObject({ stage: 'draft', word_target: 0 });
    expect(restored[0]?.last_edited_at).not.toBeNull();
  });
});
