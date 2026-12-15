import { randomUUID } from 'node:crypto';
import type { DataSource, QueryRunner } from 'typeorm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  createIsolatedTestDatabase,
  dropIsolatedTestDatabase,
  testDatabaseUrl
} from '../../test/test-database';
import { createDataSource } from './data-source';
import { ChapterHooks1762800000000 } from './migrations/1762800000000-chapter-hooks';

// M3c-6 T01 数据库级测试：章末钩子迁移 1762800000000
// 覆盖：up 建表与 3 个索引、各约束（UNIQUE slot / CHECK type / CHECK strength / CHECK status /
//       CHECK paid→payoff / FK chapter CASCADE / FK payoff SET NULL）、down 可回滚、再 up 可重建。
// 走隔离库（全新 DROP+migrate），与共用主测试库的其余文件互不影响（见 test-database.ts 说明）。

const ISOLATED_DB_NAME = 'storyforge_chapter_hooks_test';
const migration = new ChapterHooks1762800000000();

let source: DataSource;
let qr: QueryRunner;

async function queryRows<T>(sql: string, params: unknown[] = []): Promise<T[]> {
  return (await qr.query(sql, params)) as T[];
}

async function insertAuthor(displayName: string): Promise<string> {
  const rows = await queryRows<{ id: string }>(
    `INSERT INTO authors (email, display_name, password_hash) VALUES ($1, $2, 'x') RETURNING id`,
    [`m3c6-t01-${randomUUID()}@test.local`, displayName]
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

async function insertChapter(workId: string, title: string): Promise<string> {
  const volumeId = randomUUID();
  await queryRows(`INSERT INTO volumes (id, work_id, title, position) VALUES ($1, $2, '卷一', 0)`, [
    volumeId,
    workId
  ]);
  const id = randomUUID();
  await queryRows(
    `INSERT INTO chapters (id, work_id, volume_id, title, position, document, content_hash)
     VALUES ($1, $2, $3, $4, 0, '{}'::jsonb, $5)`,
    [id, workId, volumeId, title, 'a'.repeat(64)]
  );
  return id;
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

async function indexExists(name: string): Promise<boolean> {
  const rows = await queryRows<{ exists: boolean }>(
    `SELECT EXISTS (SELECT 1 FROM pg_indexes WHERE schemaname = 'public' AND indexname = $1) AS exists`,
    [name]
  );
  return rows[0]?.exists === true;
}

async function tableExists(name: string): Promise<boolean> {
  const rows = await queryRows<{ exists: boolean }>(
    `SELECT EXISTS (
       SELECT 1 FROM information_schema.tables
       WHERE table_schema = 'public' AND table_name = $1
     ) AS exists`,
    [name]
  );
  return rows[0]?.exists === true;
}

async function expectPgError(promise: Promise<unknown>, code: string): Promise<void> {
  await expect(promise).rejects.toMatchObject({ code });
}

describe('M3c-6 T01 章末钩子迁移 1762800000000', () => {
  let authorId: string;
  let workId: string;
  let chapterId: string;
  let payoffChapterId: string;

  beforeAll(async () => {
    // 防呆：确保 TEST_DATABASE_URL 指向测试库，避免误建/误删到开发库
    expect(testDatabaseUrl()).toMatch(/_test$/);
    const isolatedUrl = await createIsolatedTestDatabase(ISOLATED_DB_NAME);
    source = createDataSource(isolatedUrl);
    await source.initialize();
    await source.runMigrations(); // 空库全量 up（含本迁移）
    qr = source.createQueryRunner();
    authorId = await insertAuthor('m3c6-t01-owner');
    workId = await insertWork(authorId, 'M3c-6 T01 测试作品');
    chapterId = await insertChapter(workId, '第一章');
    payoffChapterId = await insertChapter(workId, '第二章');
  }, 300_000);

  afterAll(async () => {
    if (qr) await qr.release();
    if (source?.isInitialized) await source.destroy();
    await dropIsolatedTestDatabase(ISOLATED_DB_NAME);
  }, 300_000);

  it('up：表与 3 个索引均已建立', async () => {
    expect(await tableExists('chapter_hooks')).toBe(true);
    expect(await indexExists('idx_chapter_hooks_chapter')).toBe(true);
    expect(await indexExists('idx_chapter_hooks_work_status')).toBe(true);
    expect(await indexExists('idx_chapter_hooks_payoff')).toBe(true);
  });

  it('约束：UNIQUE / CHECK / FK 均已建立', async () => {
    expect(await constraintExists('fk_chapter_hook_chapter')).toBe(true);
    expect(await constraintExists('fk_chapter_hook_payoff')).toBe(true);
    expect(await constraintExists('uq_chapter_hook_slot')).toBe(true);
    expect(await constraintExists('ck_chapter_hook_slot')).toBe(true);
    expect(await constraintExists('ck_chapter_hook_type')).toBe(true);
    expect(await constraintExists('ck_chapter_hook_strength')).toBe(true);
    expect(await constraintExists('ck_chapter_hook_status')).toBe(true);
    expect(await constraintExists('ck_chapter_hook_paid_payoff')).toBe(true);
  });

  it('slot 唯一约束生效：同章同槽位重复被拒（unique violation）', async () => {
    await queryRows(
      `INSERT INTO chapter_hooks (id, work_id, chapter_id, slot, hook_type, strength, created_by)
       VALUES ($1, $2, $3, 1, 'info_gap', 2, $4)`,
      [randomUUID(), workId, chapterId, authorId]
    );
    await expectPgError(
      queryRows(
        `INSERT INTO chapter_hooks (id, work_id, chapter_id, slot, hook_type, strength, created_by)
         VALUES ($1, $2, $3, 1, 'crisis', 3, $4)`,
        [randomUUID(), workId, chapterId, authorId]
      ),
      '23505'
    );
  });

  it('CHECK 拒绝 slot 越界（0 / 4）', async () => {
    for (const slot of [0, 4]) {
      await expectPgError(
        queryRows(
          `INSERT INTO chapter_hooks (id, work_id, chapter_id, slot, hook_type, strength, created_by)
           VALUES ($1, $2, $3, $4, 'info_gap', 2, $5)`,
          [randomUUID(), workId, chapterId, slot, authorId]
        ),
        '23514'
      );
    }
  });

  it('CHECK 拒绝非法 hook_type', async () => {
    await expectPgError(
      queryRows(
        `INSERT INTO chapter_hooks (id, work_id, chapter_id, slot, hook_type, strength, created_by)
         VALUES ($1, $2, $3, 2, 'plot', 2, $4)`,
        [randomUUID(), workId, chapterId, authorId]
      ),
      '23514'
    );
  });

  it('CHECK 拒绝 strength 越界（0 / 4）', async () => {
    for (const strength of [0, 4]) {
      await expectPgError(
        queryRows(
          `INSERT INTO chapter_hooks (id, work_id, chapter_id, slot, hook_type, strength, created_by)
           VALUES ($1, $2, $3, 2, 'emotion', $4, $5)`,
          [randomUUID(), workId, chapterId, strength, authorId]
        ),
        '23514'
      );
    }
  });

  it('CHECK 拒绝非法 status', async () => {
    await expectPgError(
      queryRows(
        `INSERT INTO chapter_hooks (id, work_id, chapter_id, slot, hook_type, strength, status, created_by)
         VALUES ($1, $2, $3, 2, 'twist', 2, 'open', $4)`,
        [randomUUID(), workId, chapterId, authorId]
      ),
      '23514'
    );
  });

  it('CHECK 拒绝 status=paid 且 payoff_chapter_id 为空', async () => {
    await expectPgError(
      queryRows(
        `INSERT INTO chapter_hooks (id, work_id, chapter_id, slot, hook_type, strength, status, created_by)
         VALUES ($1, $2, $3, 2, 'twist', 2, 'paid', $4)`,
        [randomUUID(), workId, chapterId, authorId]
      ),
      '23514'
    );
  });

  it('status=paid 带 payoff_chapter_id 合法写入', async () => {
    const rows = await queryRows<{ id: string }>(
      `INSERT INTO chapter_hooks (id, work_id, chapter_id, slot, hook_type, strength, status, payoff_chapter_id, created_by)
       VALUES ($1, $2, $3, 3, 'twist', 2, 'paid', $4, $5) RETURNING id`,
      [randomUUID(), workId, chapterId, payoffChapterId, authorId]
    );
    expect(rows[0]?.id).toBeTruthy();
  });

  it('FK：删除埋设章节时钩子级联删除（ON DELETE CASCADE）', async () => {
    const tmpChapter = await insertChapter(workId, '级联章节');
    const hookId = randomUUID();
    await queryRows(
      `INSERT INTO chapter_hooks (id, work_id, chapter_id, slot, hook_type, strength, created_by)
       VALUES ($1, $2, $3, 1, 'info_gap', 2, $4)`,
      [hookId, workId, tmpChapter, authorId]
    );
    await queryRows(`DELETE FROM chapters WHERE id = $1`, [tmpChapter]);
    const rows = await queryRows<{ count: string }>(
      `SELECT count(*)::text AS count FROM chapter_hooks WHERE id = $1`,
      [hookId]
    );
    expect(rows[0]?.count).toBe('0');
  });

  it('FK：删除回收章节时钩子回退 planted 且 payoff_chapter_id 置空（ON DELETE SET NULL）', async () => {
    const tmpChapter = await insertChapter(workId, '回收章节');
    const tmpPayoff = await insertChapter(workId, '待删回收章');
    const hookId = randomUUID();
    await queryRows(
      `INSERT INTO chapter_hooks (id, work_id, chapter_id, slot, hook_type, strength, status, payoff_chapter_id, created_by)
       VALUES ($1, $2, $3, 1, 'twist', 2, 'planted', $4, $5)`,
      [hookId, workId, tmpChapter, tmpPayoff, authorId]
    );
    await queryRows(`DELETE FROM chapters WHERE id = $1`, [tmpPayoff]);
    const rows = await queryRows<{ status: string; payoff_chapter_id: string | null }>(
      `SELECT status, payoff_chapter_id FROM chapter_hooks WHERE id = $1`,
      [hookId]
    );
    expect(rows[0]?.status).toBe('planted');
    expect(rows[0]?.payoff_chapter_id).toBeNull();
  });

  it('down → up → down → up 可重复执行且不报错', async () => {
    expect(await tableExists('chapter_hooks')).toBe(true);

    await migration.down(qr);
    expect(await tableExists('chapter_hooks')).toBe(false);
    expect(await indexExists('idx_chapter_hooks_chapter')).toBe(false);

    await migration.up(qr);
    expect(await tableExists('chapter_hooks')).toBe(true);
    expect(await constraintExists('uq_chapter_hook_slot')).toBe(true);
    expect(await indexExists('idx_chapter_hooks_work_status')).toBe(true);

    await migration.down(qr);
    expect(await tableExists('chapter_hooks')).toBe(false);

    await migration.up(qr);
    expect(await tableExists('chapter_hooks')).toBe(true);
    // 重新 up 后外键仍可用（chapters 留存），可继续写入
    const hookId = randomUUID();
    await queryRows(
      `INSERT INTO chapter_hooks (id, work_id, chapter_id, slot, hook_type, strength, created_by)
       VALUES ($1, $2, $3, 1, 'info_gap', 2, $4)`,
      [hookId, workId, chapterId, authorId]
    );
  }, 60_000);
});
