import { randomUUID } from 'node:crypto';
import type { DataSource, QueryRunner } from 'typeorm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  createIsolatedTestDatabase,
  dropIsolatedTestDatabase,
  testDatabaseUrl
} from '../../test/test-database';
import { createDataSource } from './data-source';
import { PlotGenerationDiff1762800000800 } from './migrations/1762800000800-plot-generation-diff';

// W17 T04/T05 数据库级测试：增量建树迁移 1762800000800（技术方案 02 §2.2 / 03 §六）
// 覆盖：四列类型与可空、作品时间索引的 DESC 定义、旧草稿写入路径不受影响、
// 区间/差异/幂等快照可读写、merge_key 长度上限、down 删列不伤旧列、down/up 可逆。
// 走隔离库（全新 DROP+migrate），与共用主测试库的其余文件互不影响。

const ISOLATED_DB_NAME = 'storyforge_plot_generation_diff_test';
const migration = new PlotGenerationDiff1762800000800();

let source: DataSource;
let qr: QueryRunner;
let authorId: string;
let workId: string;
let draftId: string;
let defaultDraftId: string;

async function queryRows<T>(sql: string, params: unknown[] = []): Promise<T[]> {
  return (await qr.query(sql, params)) as T[];
}

async function columnInfo(column: string): Promise<{
  data_type: string;
  is_nullable: string;
  character_maximum_length: number | null;
} | null> {
  const rows = await queryRows<{
    data_type: string;
    is_nullable: string;
    character_maximum_length: number | null;
  }>(
    `SELECT data_type, is_nullable, character_maximum_length
       FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'plot_generation_drafts' AND column_name = $1`,
    [column]
  );
  return rows[0] ?? null;
}

async function indexDefinition(): Promise<string | null> {
  const rows = await queryRows<{ indexdef: string }>(
    `SELECT indexdef FROM pg_indexes
      WHERE schemaname = 'public' AND tablename = 'plot_generation_drafts'
        AND indexname = 'idx_plot_generation_draft_work_created'`
  );
  return rows[0]?.indexdef ?? null;
}

async function expectPgError(promise: Promise<unknown>, code: string): Promise<void> {
  await expect(promise).rejects.toMatchObject({ code });
}

describe('W17 T04/T05 增量建树迁移 1762800000800', () => {
  beforeAll(async () => {
    expect(testDatabaseUrl()).toMatch(/_test$/);
    const isolatedUrl = await createIsolatedTestDatabase(ISOLATED_DB_NAME);
    source = createDataSource(isolatedUrl);
    await source.initialize();
    await source.runMigrations();
    qr = source.createQueryRunner();

    authorId = randomUUID();
    workId = randomUUID();
    draftId = randomUUID();
    defaultDraftId = randomUUID();
    await queryRows(
      `INSERT INTO authors (id, email, display_name, password_hash) VALUES ($1, $2, 'W17 差异', 'x')`,
      [authorId, `w17-diff-${authorId}@test.local`]
    );
    await queryRows(`INSERT INTO works (id, author_id, title) VALUES ($1, $2, '增量建树作品')`, [workId, authorId]);
    // 旧单章草稿在夹具阶段写入，避免用例之间隐式依赖执行顺序：
    // defaultDraftId 只读（断言新增四列默认 NULL），draftId 供快照读写与回滚用例使用
    await queryRows(
      `INSERT INTO plot_generation_drafts (id, work_id, source, input_text) VALUES ($1, $2, 'outline', '单章大纲')`,
      [draftId, workId]
    );
    await queryRows(
      `INSERT INTO plot_generation_drafts (id, work_id, source, input_text) VALUES ($1, $2, 'outline', '默认值大纲')`,
      [defaultDraftId, workId]
    );
  }, 300_000);

  afterAll(async () => {
    if (qr) await qr.release();
    if (source?.isInitialized) await source.destroy();
    await dropIsolatedTestDatabase(ISOLATED_DB_NAME);
  }, 300_000);

  it('up：四列存在且均可空，类型与长度符合方案', async () => {
    expect(await columnInfo('source_range')).toMatchObject({ data_type: 'jsonb', is_nullable: 'YES' });
    expect(await columnInfo('diff_json')).toMatchObject({ data_type: 'jsonb', is_nullable: 'YES' });
    expect(await columnInfo('merge_key')).toMatchObject({
      data_type: 'character varying',
      is_nullable: 'YES',
      character_maximum_length: 64
    });
    expect(await columnInfo('merge_result')).toMatchObject({ data_type: 'jsonb', is_nullable: 'YES' });
  });

  it('up：作品时间索引按 created_at DESC 建立', async () => {
    const definition = await indexDefinition();
    expect(definition).toContain('(work_id, created_at DESC)');
  });

  it('旧草稿写入路径不受影响：新增四列默认 NULL', async () => {
    const rows = await queryRows<{
      status: string;
      source_range: unknown;
      diff_json: unknown;
      merge_key: string | null;
      merge_result: unknown;
    }>(`SELECT status, source_range, diff_json, merge_key, merge_result FROM plot_generation_drafts WHERE id = $1`, [
      defaultDraftId
    ]);
    expect(rows[0]).toMatchObject({
      status: 'pending',
      source_range: null,
      diff_json: null,
      merge_key: null,
      merge_result: null
    });
  });

  it('区间/差异/幂等快照可读写，merge_key 超过 64 字符被拒绝', async () => {
    const sourceRange = {
      from_chapter_id: randomUUID(),
      to_chapter_id: randomUUID(),
      chapter_ids: [randomUUID(), randomUUID()]
    };
    const diffJson = { added: [{ id: 'add-1', title: '新支线' }], modified: [], removed: [] };
    const mergeResult = { added_node_ids: [randomUUID()], version: 2 };
    await queryRows(
      `UPDATE plot_generation_drafts
          SET source_range = $2::jsonb, diff_json = $3::jsonb, merge_key = $4, merge_result = $5::jsonb
        WHERE id = $1`,
      [draftId, JSON.stringify(sourceRange), JSON.stringify(diffJson), 'merge-key-1', JSON.stringify(mergeResult)]
    );
    const rows = await queryRows<{
      source_range: typeof sourceRange;
      diff_json: typeof diffJson;
      merge_key: string;
      merge_result: typeof mergeResult;
    }>(`SELECT source_range, diff_json, merge_key, merge_result FROM plot_generation_drafts WHERE id = $1`, [draftId]);
    expect(rows[0]?.source_range).toEqual(sourceRange);
    expect(rows[0]?.diff_json).toEqual(diffJson);
    expect(rows[0]?.merge_key).toBe('merge-key-1');
    expect(rows[0]?.merge_result).toEqual(mergeResult);

    await expectPgError(
      queryRows(`UPDATE plot_generation_drafts SET merge_key = $2 WHERE id = $1`, [draftId, 'x'.repeat(65)]),
      '22001'
    );
  });

  it('down → up 可逆：删列不伤旧列，重建后旧行新列回到 NULL', async () => {
    await migration.down(qr);
    expect(await columnInfo('source_range')).toBeNull();
    expect(await columnInfo('diff_json')).toBeNull();
    expect(await columnInfo('merge_key')).toBeNull();
    expect(await columnInfo('merge_result')).toBeNull();
    expect(await indexDefinition()).toBeNull();

    const preserved = await queryRows<{ source: string; input_text: string; status: string }>(
      `SELECT source, input_text, status FROM plot_generation_drafts WHERE id = $1`,
      [draftId]
    );
    expect(preserved[0]).toMatchObject({ source: 'outline', input_text: '单章大纲', status: 'pending' });

    await migration.up(qr);
    expect(await columnInfo('source_range')).toMatchObject({ data_type: 'jsonb', is_nullable: 'YES' });
    expect(await columnInfo('merge_key')).toMatchObject({ character_maximum_length: 64 });
    expect(await indexDefinition()).toContain('(work_id, created_at DESC)');

    const restored = await queryRows<{ source_range: unknown; diff_json: unknown; merge_key: string | null }>(
      `SELECT source_range, diff_json, merge_key FROM plot_generation_drafts WHERE id = $1`,
      [draftId]
    );
    // 快照列随回滚丢失，符合技术方案「回滚前备份」口径
    expect(restored[0]).toMatchObject({ source_range: null, diff_json: null, merge_key: null });
  }, 60_000);
});
