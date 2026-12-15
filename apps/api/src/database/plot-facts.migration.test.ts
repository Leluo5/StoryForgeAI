import { randomUUID } from 'node:crypto';
import type { DataSource, QueryRunner } from 'typeorm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  createIsolatedTestDatabase,
  dropIsolatedTestDatabase,
  testDatabaseUrl
} from '../../test/test-database';
import { createDataSource } from './data-source';
import { PlotFacts1762800000100 } from './migrations/1762800000100-plot-facts';

// M3c-6 T05 数据库级测试：读者信息差地图迁移 1762800000100
// 覆盖：up 建 plot_facts / plot_fact_events 与 3 个索引、各约束
//       （FK work CASCADE / FK fact CASCADE / FK chapter CASCADE / FK chapter reveal SET NULL /
//        FK character RESTRICT / CHECK status / CHECK event_type / CHECK reader 与角色互斥）、
//       down 可回滚、再 up 可重建。
// 走隔离库（全新 DROP+migrate），与共用主测试库的其余文件互不影响（见 test-database.ts 说明）。

const ISOLATED_DB_NAME = 'storyforge_plot_facts_test';
const migration = new PlotFacts1762800000100();

let source: DataSource;
let qr: QueryRunner;

async function queryRows<T>(sql: string, params: unknown[] = []): Promise<T[]> {
  return (await qr.query(sql, params)) as T[];
}

async function insertAuthor(displayName: string): Promise<string> {
  const rows = await queryRows<{ id: string }>(
    `INSERT INTO authors (email, display_name, password_hash) VALUES ($1, $2, 'x') RETURNING id`,
    [`m3c6-t05-${randomUUID()}@test.local`, displayName]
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

async function insertCharacter(workId: string, name: string): Promise<string> {
  const id = randomUUID();
  await queryRows(
    `INSERT INTO characters (id, work_id, name, name_key)
     VALUES ($1, $2, $3, $4)`,
    [id, workId, name, name.toLowerCase()]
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

describe('M3c-6 T05 读者信息差地图迁移 1762800000100', () => {
  let authorId: string;
  let workId: string;
  let chapterId: string;
  let revealChapterId: string;
  let characterId: string;
  let factId: string;

  beforeAll(async () => {
    // 防呆：确保 TEST_DATABASE_URL 指向测试库，避免误建/误删到开发库
    expect(testDatabaseUrl()).toMatch(/_test$/);
    const isolatedUrl = await createIsolatedTestDatabase(ISOLATED_DB_NAME);
    source = createDataSource(isolatedUrl);
    await source.initialize();
    await source.runMigrations(); // 空库全量 up（含本迁移）
    qr = source.createQueryRunner();
    authorId = await insertAuthor('m3c6-t05-owner');
    workId = await insertWork(authorId, 'M3c-6 T05 测试作品');
    chapterId = await insertChapter(workId, '第一章');
    revealChapterId = await insertChapter(workId, '第二章');
    characterId = await insertCharacter(workId, '柳如烟');
  }, 300_000);

  afterAll(async () => {
    if (qr) await qr.release();
    if (source?.isInitialized) await source.destroy();
    await dropIsolatedTestDatabase(ISOLATED_DB_NAME);
  }, 300_000);

  it('up：两张表与 3 个索引均已建立', async () => {
    expect(await tableExists('plot_facts')).toBe(true);
    expect(await tableExists('plot_fact_events')).toBe(true);
    expect(await indexExists('idx_plot_fact_events_fact')).toBe(true);
    expect(await indexExists('idx_plot_fact_events_work')).toBe(true);
    expect(await indexExists('idx_plot_fact_events_character')).toBe(true);
  });

  it('约束：FK / CHECK 均已建立', async () => {
    expect(await constraintExists('fk_plot_fact_work')).toBe(true);
    expect(await constraintExists('fk_plot_fact_reveal')).toBe(true);
    expect(await constraintExists('fk_plot_fact_event_fact')).toBe(true);
    expect(await constraintExists('fk_plot_fact_event_chapter')).toBe(true);
    expect(await constraintExists('fk_plot_fact_event_character')).toBe(true);
    expect(await constraintExists('ck_plot_fact_status')).toBe(true);
    expect(await constraintExists('ck_plot_fact_event_type')).toBe(true);
    expect(await constraintExists('ck_plot_fact_event_reader')).toBe(true);
  });

  it('事实写入：active 默认；合法带 reveal 写入成功', async () => {
    const id = randomUUID();
    await queryRows(
      `INSERT INTO plot_facts (id, work_id, title, planned_reveal_chapter_id, created_by)
       VALUES ($1, $2, '主角母亲身份', $3, $4)`,
      [id, workId, revealChapterId, authorId]
    );
    factId = id;
    const rows = await queryRows<{ status: string; summary: string }>(
      `SELECT status, summary FROM plot_facts WHERE id = $1`,
      [id]
    );
    expect(rows[0]?.status).toBe('active');
    expect(rows[0]?.summary).toBe('');
  });

  it('CHECK 拒绝非法 status', async () => {
    await expectPgError(
      queryRows(
        `INSERT INTO plot_facts (id, work_id, title, status, created_by)
         VALUES ($1, $2, '非法状态', 'done', $3)`,
        [randomUUID(), workId, authorId]
      ),
      '23514'
    );
  });

  it('CHECK 拒绝非法 event_type', async () => {
    await expectPgError(
      queryRows(
        `INSERT INTO plot_fact_events (id, work_id, fact_id, chapter_id, character_id, event_type, created_by)
         VALUES ($1, $2, $3, $4, $5, 'learn', $6)`,
        [randomUUID(), workId, factId, chapterId, characterId, authorId]
      ),
      '23514'
    );
  });

  it('CHECK 拒绝 reader_learn 携带角色（互斥约束）', async () => {
    await expectPgError(
      queryRows(
        `INSERT INTO plot_fact_events (id, work_id, fact_id, chapter_id, character_id, event_type, created_by)
         VALUES ($1, $2, $3, $4, $5, 'reader_learn', $6)`,
        [randomUUID(), workId, factId, chapterId, characterId, authorId]
      ),
      '23514'
    );
  });

  it('CHECK 拒绝非 reader_learn 缺角色', async () => {
    await expectPgError(
      queryRows(
        `INSERT INTO plot_fact_events (id, work_id, fact_id, chapter_id, event_type, created_by)
         VALUES ($1, $2, $3, $4, 'character_learn', $5)`,
        [randomUUID(), workId, factId, chapterId, authorId]
      ),
      '23514'
    );
  });

  it('事件写入：reader_learn 不带角色合法，character_learn 带角色合法', async () => {
    const readerId = randomUUID();
    await queryRows(
      `INSERT INTO plot_fact_events (id, work_id, fact_id, chapter_id, event_type, created_by)
       VALUES ($1, $2, $3, $4, 'reader_learn', $5)`,
      [readerId, workId, factId, chapterId, authorId]
    );
    const charId = randomUUID();
    await queryRows(
      `INSERT INTO plot_fact_events (id, work_id, fact_id, chapter_id, character_id, event_type, created_by)
       VALUES ($1, $2, $3, $4, $5, 'character_learn', $6)`,
      [charId, workId, factId, chapterId, characterId, authorId]
    );
    const rows = await queryRows<{ count: string }>(
      `SELECT count(*)::text AS count FROM plot_fact_events WHERE fact_id = $1`,
      [factId]
    );
    expect(rows[0]?.count).toBe('2');
  });

  it('FK：删除章节时事件级联删除（ON DELETE CASCADE），事实 reveal 置空', async () => {
    // 临时章节：建一个只有 reader_learn 事件的章
    const tmpChapter = await insertChapter(workId, '级联章节');
    await queryRows(
      `INSERT INTO plot_fact_events (id, work_id, fact_id, chapter_id, event_type, created_by)
       VALUES ($1, $2, $3, $4, 'reader_learn', $5)`,
      [randomUUID(), workId, factId, tmpChapter, authorId]
    );
    await queryRows(`DELETE FROM chapters WHERE id = $1`, [tmpChapter]);
    const rows = await queryRows<{ count: string }>(
      `SELECT count(*)::text AS count FROM plot_fact_events WHERE chapter_id = $1`,
      [tmpChapter]
    );
    expect(rows[0]?.count).toBe('0');

    // reveal 章节删除 → 事实 planned_reveal_chapter_id 置空（ON DELETE SET NULL）
    const tmpReveal = await insertChapter(workId, '待删揭示章');
    await queryRows(`UPDATE plot_facts SET planned_reveal_chapter_id = $1 WHERE id = $2`, [
      tmpReveal,
      factId
    ]);
    await queryRows(`DELETE FROM chapters WHERE id = $1`, [tmpReveal]);
    const revealRows = await queryRows<{ planned_reveal_chapter_id: string | null }>(
      `SELECT planned_reveal_chapter_id FROM plot_facts WHERE id = $1`,
      [factId]
    );
    expect(revealRows[0]?.planned_reveal_chapter_id).toBeNull();
  });

  it('FK：删除事实时事件级联删除（ON DELETE CASCADE）', async () => {
    const tmpFact = randomUUID();
    await queryRows(
      `INSERT INTO plot_facts (id, work_id, title, created_by)
       VALUES ($1, $2, '级联事实', $3)`,
      [tmpFact, workId, authorId]
    );
    await queryRows(
      `INSERT INTO plot_fact_events (id, work_id, fact_id, chapter_id, event_type, created_by)
       VALUES ($1, $2, $3, $4, 'reader_learn', $5)`,
      [randomUUID(), workId, tmpFact, chapterId, authorId]
    );
    await queryRows(`DELETE FROM plot_facts WHERE id = $1`, [tmpFact]);
    const rows = await queryRows<{ count: string }>(
      `SELECT count(*)::text AS count FROM plot_fact_events WHERE fact_id = $1`,
      [tmpFact]
    );
    expect(rows[0]?.count).toBe('0');
  });

  it('FK：删除有知情事件的角色被拒（ON DELETE RESTRICT）', async () => {
    await expectPgError(queryRows(`DELETE FROM characters WHERE id = $1`, [characterId]), '23503');
  });

  it('down → up → down → up 可重复执行且不报错', async () => {
    expect(await tableExists('plot_facts')).toBe(true);

    await migration.down(qr);
    expect(await tableExists('plot_facts')).toBe(false);
    expect(await tableExists('plot_fact_events')).toBe(false);
    expect(await indexExists('idx_plot_fact_events_fact')).toBe(false);

    await migration.up(qr);
    expect(await tableExists('plot_facts')).toBe(true);
    expect(await tableExists('plot_fact_events')).toBe(true);
    expect(await constraintExists('ck_plot_fact_event_reader')).toBe(true);
    expect(await indexExists('idx_plot_fact_events_work')).toBe(true);

    await migration.down(qr);
    expect(await tableExists('plot_facts')).toBe(false);

    await migration.up(qr);
    expect(await tableExists('plot_facts')).toBe(true);
    // 重新 up 后外键仍可用（works/chapters/characters 留存），可继续写入
    const reId = randomUUID();
    await queryRows(
      `INSERT INTO plot_facts (id, work_id, title, created_by)
       VALUES ($1, $2, '重建后事实', $3)`,
      [reId, workId, authorId]
    );
  }, 60_000);
});
