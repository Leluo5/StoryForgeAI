import { randomUUID } from 'node:crypto';
import type { DataSource, QueryRunner } from 'typeorm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  createIsolatedTestDatabase,
  dropIsolatedTestDatabase,
  testDatabaseUrl
} from '../../test/test-database';
import { createDataSource } from './data-source';
import { ReaderFeedbackLinks1762800000500 } from './migrations/1762800000500-reader-feedback-links';

// M3c-6 T21 数据库级测试：读者反馈关联迁移 1762800000500（读者反馈闭环设计 §4.1 / §4.3）
// 覆盖：建表与索引、CHECK（信号枚举 / 有无数值 / 样本量）、唯一约束（含 COALESCE 空结束章）、
//       FK 级联、结束章删除触发器置 truncated（RF-09）、down/up 可逆。
// 走隔离库（全新 DROP+migrate），与共用主测试库的其余文件互不影响。

const ISOLATED_DB_NAME = 'storyforge_reader_feedback_test';
const migration = new ReaderFeedbackLinks1762800000500();

let source: DataSource;
let qr: QueryRunner;

async function queryRows<T>(sql: string, params: unknown[] = []): Promise<T[]> {
  return (await qr.query(sql, params)) as T[];
}

async function insertWork(): Promise<{ authorId: string; workId: string }> {
  const rows = await queryRows<{ id: string }>(
    `INSERT INTO authors (email, display_name, password_hash) VALUES ($1, 'T21', 'x') RETURNING id`,
    [`m3c6-t21-${randomUUID()}@test.local`]
  );
  const authorId = rows[0]!.id;
  const workId = randomUUID();
  await queryRows(`INSERT INTO works (id, author_id, title) VALUES ($1, $2, 'T21 作品')`, [workId, authorId]);
  return { authorId, workId };
}

async function insertEntry(authorId: string, entryType = 'reader_feedback'): Promise<string> {
  const id = randomUUID();
  // content_hash 在全局库按 (owner_id, content_hash) 唯一，必须逐条不同
  const contentHash = id.replace(/-/g, '').padEnd(64, '0');
  await queryRows(
    `INSERT INTO knowledge_entries
       (id, owner_id, library_scope, entry_type, title, title_key, original_text, content_hash)
     VALUES ($1, $2, 'global', $3, '读者反馈', $4, '第 3 章追读下滑', $5)`,
    [id, authorId, entryType, `读者反馈-${id}`, contentHash]
  );
  return id;
}

async function insertChapter(workId: string, title: string, position: number): Promise<string> {
  const volumeId = randomUUID();
  await queryRows(`INSERT INTO volumes (id, work_id, title, position) VALUES ($1, $2, '卷一', 0)`, [
    volumeId,
    workId
  ]);
  const id = randomUUID();
  await queryRows(
    `INSERT INTO chapters (id, work_id, volume_id, title, position, document, content_hash)
     VALUES ($1, $2, $3, $4, $5, '{}'::jsonb, $6)`,
    [id, workId, volumeId, title, position, 'c'.repeat(64)]
  );
  return id;
}

async function insertLink(options: {
  workId: string;
  entryId: string;
  startChapterId: string;
  endChapterId?: string | null;
  signalKind?: string;
  metricValue?: number | null;
  sampleSize?: number | null;
  createdBy: string;
}): Promise<string> {
  const id = randomUUID();
  await queryRows(
    `INSERT INTO reader_feedback_links
       (id, work_id, entry_id, start_chapter_id, end_chapter_id, signal_kind, metric_value, sample_size, created_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
    [
      id,
      options.workId,
      options.entryId,
      options.startChapterId,
      options.endChapterId ?? null,
      options.signalKind ?? 'drop_rate',
      options.metricValue === undefined ? 10 : options.metricValue,
      options.sampleSize ?? null,
      options.createdBy
    ]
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
       SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = $1
     ) AS exists`,
    [name]
  );
  return rows[0]?.exists === true;
}

async function triggerExists(name: string): Promise<boolean> {
  const rows = await queryRows<{ exists: boolean }>(
    `SELECT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = $1 AND NOT tgisinternal) AS exists`,
    [name]
  );
  return rows[0]?.exists === true;
}

async function expectPgError(promise: Promise<unknown>, code: string): Promise<void> {
  await expect(promise).rejects.toMatchObject({ code });
}

describe('M3c-6 T21 读者反馈关联迁移 1762800000500', () => {
  let authorId: string;
  let workId: string;
  let entryId: string;
  let chapter1: string;
  let chapter2: string;
  let chapter3: string;

  beforeAll(async () => {
    expect(testDatabaseUrl()).toMatch(/_test$/);
    const isolatedUrl = await createIsolatedTestDatabase(ISOLATED_DB_NAME);
    source = createDataSource(isolatedUrl);
    await source.initialize();
    await source.runMigrations();
    qr = source.createQueryRunner();
    ({ authorId, workId } = await insertWork());
    entryId = await insertEntry(authorId);
    chapter1 = await insertChapter(workId, '第一章', 0);
    chapter2 = await insertChapter(workId, '第二章', 0);
    chapter3 = await insertChapter(workId, '第三章', 0);
  }, 300_000);

  afterAll(async () => {
    if (qr) await qr.release();
    if (source?.isInitialized) await source.destroy();
    await dropIsolatedTestDatabase(ISOLATED_DB_NAME);
  }, 300_000);

  it('up：表、索引、约束与触发器均已建立', async () => {
    expect(await tableExists('reader_feedback_links')).toBe(true);
    expect(await indexExists('uq_reader_link_identity')).toBe(true);
    expect(await indexExists('idx_reader_links_work_start')).toBe(true);
    expect(await indexExists('idx_reader_links_entry')).toBe(true);
    for (const name of [
      'fk_reader_link_work',
      'fk_reader_link_entry',
      'fk_reader_link_start',
      'fk_reader_link_end',
      'ck_reader_link_kind',
      'ck_reader_link_value',
      'ck_reader_link_sample'
    ]) {
      expect(await constraintExists(name)).toBe(true);
    }
    expect(await triggerExists('trg_chapter_reader_links_truncated')).toBe(true);
  });

  it('CHECK：非法信号类型被拒绝，五种合法信号均可写入', async () => {
    await expectPgError(
      insertLink({ workId, entryId, startChapterId: chapter1, signalKind: 'drop', createdBy: authorId }),
      '23514'
    );
    for (const signalKind of ['drop_rate', 'retention', 'abandon_rate', 'sentiment']) {
      await insertLink({ workId, entryId, startChapterId: chapter1, signalKind, createdBy: authorId });
    }
    await insertLink({
      workId,
      entryId,
      startChapterId: chapter1,
      signalKind: 'note',
      metricValue: null,
      createdBy: authorId
    });
  });

  it('CHECK：note 必须无数值，非 note 必须有数值', async () => {
    await expectPgError(
      insertLink({
        workId,
        entryId,
        startChapterId: chapter2,
        signalKind: 'note',
        metricValue: 5,
        createdBy: authorId
      }),
      '23514'
    );
    await expectPgError(
      insertLink({
        workId,
        entryId,
        startChapterId: chapter2,
        signalKind: 'sentiment',
        metricValue: null,
        createdBy: authorId
      }),
      '23514'
    );
  });

  it('CHECK：sample_size 只能为空或正整数', async () => {
    await expectPgError(
      insertLink({
        workId,
        entryId,
        startChapterId: chapter2,
        signalKind: 'sentiment',
        metricValue: -50,
        sampleSize: 0,
        createdBy: authorId
      }),
      '23514'
    );
    await insertLink({
      workId,
      entryId,
      startChapterId: chapter2,
      signalKind: 'sentiment',
      metricValue: -50,
      sampleSize: 12,
      createdBy: authorId
    });
  });

  it('唯一约束：同条目 + 起始章 + 空结束章 + 信号重复被拒（COALESCE 归一）', async () => {
    const chapter = await insertChapter(workId, '唯一章', 0);
    await insertLink({ workId, entryId, startChapterId: chapter, createdBy: authorId });
    await expectPgError(
      insertLink({ workId, entryId, startChapterId: chapter, createdBy: authorId }),
      '23505'
    );
    // 信号不同、结束章不同均允许
    await insertLink({ workId, entryId, startChapterId: chapter, signalKind: 'retention', createdBy: authorId });
    await insertLink({
      workId,
      entryId,
      startChapterId: chapter,
      endChapterId: chapter1,
      signalKind: 'abandon_rate',
      createdBy: authorId
    });
  });

  it('FK：删除知识库条目时关联级联删除（RF-08）', async () => {
    const chapter = await insertChapter(workId, '级联章', 0);
    const tempEntry = await insertEntry(authorId);
    const linkId = await insertLink({ workId, entryId: tempEntry, startChapterId: chapter, createdBy: authorId });
    await queryRows(`DELETE FROM knowledge_entries WHERE id = $1`, [tempEntry]);
    const rows = await queryRows<{ count: string }>(
      `SELECT count(*)::text AS count FROM reader_feedback_links WHERE id = $1`,
      [linkId]
    );
    expect(rows[0]?.count).toBe('0');
  });

  it('FK：删除起始章时关联级联删除', async () => {
    const chapter = await insertChapter(workId, '起始级联章', 0);
    const linkId = await insertLink({ workId, entryId, startChapterId: chapter, createdBy: authorId });
    await queryRows(`DELETE FROM chapters WHERE id = $1`, [chapter]);
    const rows = await queryRows<{ count: string }>(
      `SELECT count(*)::text AS count FROM reader_feedback_links WHERE id = $1`,
      [linkId]
    );
    expect(rows[0]?.count).toBe('0');
  });

  it('RF-09：删除结束章时关联置 end_chapter_id=NULL 且 truncated=true', async () => {
    const start = await insertChapter(workId, '区间起始', 0);
    const end = await insertChapter(workId, '区间结束', 0);
    const linkId = await insertLink({
      workId,
      entryId,
      startChapterId: start,
      endChapterId: end,
      createdBy: authorId
    });
    await queryRows(`DELETE FROM chapters WHERE id = $1`, [end]);
    const rows = await queryRows<{ end_chapter_id: string | null; truncated: boolean; start_chapter_id: string }>(
      `SELECT end_chapter_id, truncated, start_chapter_id FROM reader_feedback_links WHERE id = $1`,
      [linkId]
    );
    expect(rows[0]).toMatchObject({ end_chapter_id: null, truncated: true, start_chapter_id: start });
  });

  it('RF-13：重新给出结束章并清除 truncated 后可再次参与汇总', async () => {
    const start = await insertChapter(workId, '重选起始', 0);
    const end = await insertChapter(workId, '重选结束', 0);
    const linkId = await insertLink({
      workId,
      entryId,
      startChapterId: start,
      endChapterId: end,
      createdBy: authorId
    });
    await queryRows(`DELETE FROM chapters WHERE id = $1`, [end]);
    const replacement = await insertChapter(workId, '新结束', 0);
    await queryRows(
      `UPDATE reader_feedback_links SET end_chapter_id = $1, truncated = false WHERE id = $2`,
      [replacement, linkId]
    );
    const rows = await queryRows<{ truncated: boolean; end_chapter_id: string }>(
      `SELECT truncated, end_chapter_id FROM reader_feedback_links WHERE id = $1`,
      [linkId]
    );
    expect(rows[0]).toMatchObject({ truncated: false, end_chapter_id: replacement });
  });

  it('down → up 可逆：表、索引与触发器成对增删', async () => {
    await migration.down(qr);
    expect(await tableExists('reader_feedback_links')).toBe(false);
    expect(await indexExists('uq_reader_link_identity')).toBe(false);
    expect(await triggerExists('trg_chapter_reader_links_truncated')).toBe(false);

    await migration.up(qr);
    expect(await tableExists('reader_feedback_links')).toBe(true);
    expect(await indexExists('uq_reader_link_identity')).toBe(true);
    expect(await triggerExists('trg_chapter_reader_links_truncated')).toBe(true);
    // chapters 仍在，触发器可继续工作
    const start = await insertChapter(workId, '回滚后起始', 0);
    const end = await insertChapter(workId, '回滚后结束', 0);
    const linkId = await insertLink({
      workId,
      entryId,
      startChapterId: start,
      endChapterId: end,
      createdBy: authorId
    });
    await queryRows(`DELETE FROM chapters WHERE id = $1`, [end]);
    const rows = await queryRows<{ truncated: boolean }>(
      `SELECT truncated FROM reader_feedback_links WHERE id = $1`,
      [linkId]
    );
    expect(rows[0]?.truncated).toBe(true);
  }, 60_000);
});
