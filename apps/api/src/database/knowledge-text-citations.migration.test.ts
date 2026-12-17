import { randomUUID } from 'node:crypto';
import type { DataSource, QueryRunner } from 'typeorm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createIsolatedTestDatabase, dropIsolatedTestDatabase, testDatabaseUrl } from '../../test/test-database';
import { createDataSource } from './data-source';
import { KnowledgeTextCitations1762800002400 } from './migrations/1762800002400-knowledge-text-citations';

// M-Ed-6 T02 数据库级测试：正文知识引用迁移 1762800002400
// 覆盖：knowledge_work_refs.origin（默认 manual / CHECK / 存量不改写）、
//       knowledge_text_citations 表与 3 索引、uq_ktc 幂等、chk_ktc_type、
//       entry 删除 SET NULL 保留快照、chapter 删除 CASCADE、down/up 可重复执行。
const ISOLATED_DB_NAME = 'storyforge_knowledge_citations_test';
const migration = new KnowledgeTextCitations1762800002400();

let source: DataSource;
let qr: QueryRunner;

async function rows<T>(sql: string, params: unknown[] = []): Promise<T[]> {
  return (await qr.query(sql, params)) as T[];
}

async function insertAuthor(): Promise<string> {
  const result = await rows<{ id: string }>(
    `INSERT INTO authors (email, display_name, password_hash) VALUES ($1, 'M-Ed-6 T02', 'x') RETURNING id`,
    [`med6-t02-${randomUUID()}@test.local`]
  );
  return result[0]!.id;
}

async function insertWork(authorId: string): Promise<string> {
  const id = randomUUID();
  await rows(`INSERT INTO works (id, author_id, title) VALUES ($1, $2, '正文引用测试作品')`, [id, authorId]);
  return id;
}

async function insertChapter(workId: string): Promise<string> {
  const volumeId = randomUUID();
  await rows(`INSERT INTO volumes (id, work_id, title, position) VALUES ($1, $2, '卷一', 0)`, [volumeId, workId]);
  const id = randomUUID();
  await rows(
    `INSERT INTO chapters (id, work_id, volume_id, title, position, document, content_hash)
     VALUES ($1, $2, $3, '第一章', 0, '{}'::jsonb, $4)`,
    [id, workId, volumeId, 'a'.repeat(64)]
  );
  return id;
}

async function insertEntry(authorId: string, workId: string): Promise<string> {
  const id = randomUUID();
  await rows(
    `INSERT INTO knowledge_entries
       (id, owner_id, library_scope, work_id, entry_type, type_source, title, title_key,
        original_text, content_hash, search_text, structure_status)
     VALUES ($1, $2, 'work', $3, 'character', 'manual', '林远', '林远', '林远', $4, '林远', 'ready')`,
    [id, authorId, workId, randomUUID().replace(/-/g, '').repeat(2).slice(0, 64)]
  );
  return id;
}

async function tableExists(name: string): Promise<boolean> {
  const result = await rows<{ exists: boolean }>(
    `SELECT EXISTS (
       SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = $1
     ) AS exists`,
    [name]
  );
  return result[0]?.exists === true;
}

async function columnExists(table: string, column: string): Promise<boolean> {
  const result = await rows<{ exists: boolean }>(
    `SELECT EXISTS (
       SELECT 1 FROM information_schema.columns
       WHERE table_schema = 'public' AND table_name = $1 AND column_name = $2
     ) AS exists`,
    [table, column]
  );
  return result[0]?.exists === true;
}

async function indexExists(name: string): Promise<boolean> {
  const result = await rows<{ exists: boolean }>(
    `SELECT EXISTS (SELECT 1 FROM pg_indexes WHERE schemaname = 'public' AND indexname = $1) AS exists`,
    [name]
  );
  return result[0]?.exists === true;
}

async function constraintExists(name: string): Promise<boolean> {
  const result = await rows<{ exists: boolean }>(
    `SELECT EXISTS (
       SELECT 1 FROM pg_constraint c
       JOIN pg_class t ON t.oid = c.conrelid
       JOIN pg_namespace n ON n.oid = t.relnamespace
       WHERE c.conname = $1 AND n.nspname = 'public'
     ) AS exists`,
    [name]
  );
  return result[0]?.exists === true;
}

async function expectPgError(promise: Promise<unknown>, code: string): Promise<void> {
  await expect(promise).rejects.toMatchObject({ code });
}

describe('M-Ed-6 T02 正文知识引用迁移 1762800002400', () => {
  let authorId: string;
  let workId: string;
  let chapterId: string;
  let entryId: string;

  beforeAll(async () => {
    expect(testDatabaseUrl()).toMatch(/_test$/);
    const isolatedUrl = await createIsolatedTestDatabase(ISOLATED_DB_NAME);
    source = createDataSource(isolatedUrl);
    await source.initialize();
    await source.runMigrations();
    qr = source.createQueryRunner();
    authorId = await insertAuthor();
    workId = await insertWork(authorId);
    chapterId = await insertChapter(workId);
    entryId = await insertEntry(authorId, workId);
  }, 300_000);

  afterAll(async () => {
    if (qr) await qr.release();
    if (source?.isInitialized) await source.destroy();
    await dropIsolatedTestDatabase(ISOLATED_DB_NAME);
  }, 300_000);

  it('up：origin 列与引用表、3 个索引均已建立', async () => {
    expect(await columnExists('knowledge_work_refs', 'origin')).toBe(true);
    expect(await tableExists('knowledge_text_citations')).toBe(true);
    expect(await indexExists('idx_ktc_chapter')).toBe(true);
    expect(await indexExists('idx_ktc_entry')).toBe(true);
    expect(await indexExists('idx_ktc_work')).toBe(true);
    expect(await constraintExists('chk_kwr_origin')).toBe(true);
    expect(await constraintExists('chk_ktc_type')).toBe(true);
    expect(await constraintExists('uq_ktc')).toBe(true);
  });

  it('origin 默认 manual，可显式 citation，CHECK 拒绝非法值', async () => {
    const refId = randomUUID();
    await rows(
      `INSERT INTO knowledge_work_refs
         (id, owner_id, work_id, entry_id, snapshot_title, snapshot_type, added_by)
       VALUES ($1, $2, $3, $4, '林远', 'character', $2)`,
      [refId, authorId, workId, entryId]
    );
    const inserted = await rows<{ origin: string }>(`SELECT origin FROM knowledge_work_refs WHERE id = $1`, [refId]);
    expect(inserted[0]?.origin).toBe('manual');

    await rows(`UPDATE knowledge_work_refs SET origin = 'citation' WHERE id = $1`, [refId]);
    const updated = await rows<{ origin: string }>(`SELECT origin FROM knowledge_work_refs WHERE id = $1`, [refId]);
    expect(updated[0]?.origin).toBe('citation');

    await expectPgError(
      rows(`UPDATE knowledge_work_refs SET origin = 'auto' WHERE id = $1`, [refId]),
      '23514'
    );
  });

  it('uq_ktc 幂等：同 entry + 章 + 段落重复插入被拒', async () => {
    const pid = randomUUID();
    await rows(
      `INSERT INTO knowledge_text_citations
         (id, work_id, entry_id, entry_title_snapshot, entry_type_snapshot, chapter_id, paragraph_pid, excerpt, created_by)
       VALUES ($1, $2, $3, '林远', 'character', $4, $5, '雪落满肩', $6)`,
      [randomUUID(), workId, entryId, chapterId, pid, authorId]
    );
    await expectPgError(
      rows(
        `INSERT INTO knowledge_text_citations
           (id, work_id, entry_id, entry_title_snapshot, entry_type_snapshot, chapter_id, paragraph_pid, created_by)
         VALUES ($1, $2, $3, '林远', 'character', $4, $5, $6)`,
        [randomUUID(), workId, entryId, chapterId, pid, authorId]
      ),
      '23505'
    );
  });

  it('chk_ktc_type 拒绝非法引用类型', async () => {
    await expectPgError(
      rows(
        `INSERT INTO knowledge_text_citations
           (id, work_id, entry_id, chapter_id, paragraph_pid, citation_type, created_by)
         VALUES ($1, $2, $3, $4, $5, 'quote', $6)`,
        [randomUUID(), workId, entryId, chapterId, randomUUID(), authorId]
      ),
      '23514'
    );
  });

  it('条目彻底删除：entry_id SET NULL，标题/类型快照保留', async () => {
    const tempEntry = await insertEntry(authorId, workId);
    const citationId = randomUUID();
    await rows(
      `INSERT INTO knowledge_text_citations
         (id, work_id, entry_id, entry_title_snapshot, entry_type_snapshot, chapter_id, paragraph_pid, created_by)
       VALUES ($1, $2, $3, '林远', 'character', $4, $5, $6)`,
      [citationId, workId, tempEntry, chapterId, randomUUID(), authorId]
    );
    await rows(`DELETE FROM knowledge_entries WHERE id = $1`, [tempEntry]);
    const result = await rows<{ entry_id: string | null; entry_title_snapshot: string; citing: string }>(
      `SELECT entry_id, entry_title_snapshot, entry_type_snapshot AS citing
       FROM knowledge_text_citations WHERE id = $1`,
      [citationId]
    );
    expect(result[0]?.entry_id).toBeNull();
    expect(result[0]?.entry_title_snapshot).toBe('林远');
    expect(result[0]?.citing).toBe('character');
  });

  it('章节删除：引用级联删除（ON DELETE CASCADE）', async () => {
    const tempChapter = await insertChapter(workId);
    const citationId = randomUUID();
    await rows(
      `INSERT INTO knowledge_text_citations
         (id, work_id, entry_id, chapter_id, paragraph_pid, created_by)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [citationId, workId, entryId, tempChapter, randomUUID(), authorId]
    );
    await rows(`DELETE FROM chapters WHERE id = $1`, [tempChapter]);
    const result = await rows<{ count: string }>(
      `SELECT count(*)::text AS count FROM knowledge_text_citations WHERE id = $1`,
      [citationId]
    );
    expect(result[0]?.count).toBe('0');
  });

  it('down → up → down → up 可重复执行，且 origin 存量行为不变', async () => {
    await migration.down(qr);
    expect(await tableExists('knowledge_text_citations')).toBe(false);
    expect(await columnExists('knowledge_work_refs', 'origin')).toBe(false);
    expect(await constraintExists('chk_kwr_origin')).toBe(false);

    await migration.up(qr);
    expect(await tableExists('knowledge_text_citations')).toBe(true);
    expect(await columnExists('knowledge_work_refs', 'origin')).toBe(true);
    const refs = await rows<{ origin: string }>(`SELECT origin FROM knowledge_work_refs LIMIT 1`);
    expect(refs[0]?.origin).toBe('manual'); // 重新加列后默认值生效，不回溯改写

    await migration.down(qr);
    expect(await tableExists('knowledge_text_citations')).toBe(false);
    await migration.up(qr);
    const citationId = randomUUID();
    await rows(
      `INSERT INTO knowledge_text_citations
         (id, work_id, entry_id, chapter_id, paragraph_pid, created_by)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [citationId, workId, entryId, chapterId, randomUUID(), authorId]
    );
    const result = await rows<{ count: string }>(
      `SELECT count(*)::text AS count FROM knowledge_text_citations WHERE id = $1`,
      [citationId]
    );
    expect(result[0]?.count).toBe('1');
  }, 120_000);
});
