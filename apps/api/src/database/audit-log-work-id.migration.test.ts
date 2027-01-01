import { randomUUID } from 'node:crypto';
import type { DataSource, QueryRunner } from 'typeorm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createIsolatedTestDatabase, dropIsolatedTestDatabase, testDatabaseUrl } from '../../test/test-database';
import { createDataSource } from './data-source';
import { AuditLogWorkId1762800003800 } from './migrations/1762800003800-audit-log-work-id';

// 批次 1 T1.6：审计 work_id 列化迁移 1762800003800 的数据库级 up/down/up 回执。
// 覆盖：up 回填存量 detail.work_id（仅标准 UUID）、非法 / 缺失保持 NULL；down 只删列与索引、
//       审计行与 detail 保留；再 up 可重建并重新回填。走隔离库，与其余测试文件互不影响。

const ISOLATED_DB_NAME = 'storyforge_audit_work_id_test';
const INDEX_NAME = 'idx_audit_logs_work_created';
const migration = new AuditLogWorkId1762800003800();

const WORK_ID = randomUUID();
const INVALID_WORK_ID = 'not-a-uuid';
const LEGACY_ID = randomUUID();
const INVALID_ID = randomUUID();
const ACCOUNT_LEVEL_ID = randomUUID();

let source: DataSource;
let qr: QueryRunner;
let authorId: string;

async function queryRows<T>(sql: string, params: unknown[] = []): Promise<T[]> {
  return (await qr.query(sql, params)) as T[];
}

async function columnMeta(): Promise<{ is_nullable: string; data_type: string } | undefined> {
  const rows = await queryRows<{ is_nullable: string; data_type: string }>(
    `SELECT is_nullable, data_type FROM information_schema.columns
     WHERE table_schema = 'public' AND table_name = 'audit_logs' AND column_name = 'work_id'`
  );
  return rows[0];
}

async function indexExists(): Promise<boolean> {
  const rows = await queryRows<{ indexname: string }>(
    `SELECT indexname FROM pg_indexes
     WHERE schemaname = 'public' AND tablename = 'audit_logs' AND indexname = $1`,
    [INDEX_NAME]
  );
  return rows.length === 1;
}

async function insertLegacyAuditRow(id: string, detail: Record<string, unknown>): Promise<void> {
  await queryRows(
    `INSERT INTO audit_logs (id, actor_id, action, target_type, target_id, detail)
     VALUES ($1, $2, $3, 'todo', NULL, $4::jsonb)`,
    [id, authorId, id === LEGACY_ID ? 'legacy_action' : 'legacy_other', JSON.stringify(detail)]
  );
}

async function auditRowCount(): Promise<number> {
  const rows = await queryRows<{ count: number }>(`SELECT count(*)::int AS count FROM audit_logs`);
  return rows[0]!.count;
}

describe('批次 1 T1.6 审计 work_id 列化迁移 1762800003800', () => {
  beforeAll(async () => {
    expect(testDatabaseUrl()).toMatch(/_test$/);
    const isolatedUrl = await createIsolatedTestDatabase(ISOLATED_DB_NAME);
    source = createDataSource(isolatedUrl);
    await source.initialize();
    await source.runMigrations();

    // 回退到迁移前，构造真实存量数据（此时 work_id 列不存在）。
    // 1762800003800 之后又新增了 ai-task-usage / ai-task-channel-n8n / ai-task-retention-indexes 等
    // 迁移，而 undoLastMigration 一次只回退一个，故循环回退直到 work_id 列被撤销，
    // 避免测试依赖「1762800003800 是最后一个迁移」这一脆弱假设。
    // 上限 24 只是防失控护栏，不按当前注册表条数取值——新增迁移不应再改这里
    // （CI 教训：上限曾为 8，恰好等于当时 3800 之后的迁移数，第 9 条迁移一进来就退不到 3800）。
    qr = source.createQueryRunner();
    for (let attempt = 0; attempt < 24 && (await columnMeta()) !== undefined; attempt++) {
      await source.undoLastMigration();
    }
    expect(await columnMeta()).toBeUndefined();

    const authorRows = await queryRows<{ id: string }>(
      `INSERT INTO authors (email, display_name, password_hash) VALUES ($1, '审计迁移', 'x') RETURNING id`,
      [`audit-work-id-${randomUUID()}@test.local`]
    );
    authorId = authorRows[0]!.id;
    await insertLegacyAuditRow(LEGACY_ID, { work_id: WORK_ID });
    await insertLegacyAuditRow(INVALID_ID, { work_id: INVALID_WORK_ID });
    await insertLegacyAuditRow(ACCOUNT_LEVEL_ID, { actor_scope: 'account' });

    await migration.up(qr);
  }, 300_000);

  afterAll(async () => {
    if (qr) await qr.release();
    if (source?.isInitialized) await source.destroy();
    await dropIsolatedTestDatabase(ISOLATED_DB_NAME);
  }, 300_000);

  it('up：work_id 为 uuid NULL，索引存在，存量行按 detail.work_id 回填', async () => {
    const meta = await columnMeta();
    expect(meta?.is_nullable).toBe('YES');
    expect(meta?.data_type).toBe('uuid');
    expect(await indexExists()).toBe(true);

    const rows = await queryRows<{ id: string; work_id: string | null }>(
      `SELECT id, work_id FROM audit_logs ORDER BY id`
    );
    const byId = new Map(rows.map((row) => [row.id, row.work_id]));
    expect(byId.get(LEGACY_ID)).toBe(WORK_ID);
    // 非标准 UUID 与无作品归属的账号级审计保持 NULL
    expect(byId.get(INVALID_ID)).toBeNull();
    expect(byId.get(ACCOUNT_LEVEL_ID)).toBeNull();
  });

  it('up 幂等可重跑，不覆盖已有列值', async () => {
    await queryRows(`UPDATE audit_logs SET work_id = NULL WHERE id = $1`, [LEGACY_ID]);
    await migration.up(qr);
    const rows = await queryRows<{ work_id: string | null }>(`SELECT work_id FROM audit_logs WHERE id = $1`, [LEGACY_ID]);
    // 重跑只回填 NULL 且 detail 合法的行
    expect(rows[0]?.work_id).toBe(WORK_ID);
  });

  it('down：只删索引与列，审计行与 detail 保留', async () => {
    const before = await auditRowCount();
    await migration.down(qr);
    expect(await columnMeta()).toBeUndefined();
    expect(await indexExists()).toBe(false);
    expect(await auditRowCount()).toBe(before);

    const rows = await queryRows<{ detail: { work_id?: string } }>(
      `SELECT detail FROM audit_logs WHERE id = $1`,
      [LEGACY_ID]
    );
    expect(rows[0]?.detail.work_id).toBe(WORK_ID);
  });

  it('再 up：列与索引重建，存量行重新回填', async () => {
    await migration.up(qr);
    const meta = await columnMeta();
    expect(meta?.is_nullable).toBe('YES');
    expect(meta?.data_type).toBe('uuid');
    expect(await indexExists()).toBe(true);
    const rows = await queryRows<{ work_id: string | null }>(`SELECT work_id FROM audit_logs WHERE id = $1`, [LEGACY_ID]);
    expect(rows[0]?.work_id).toBe(WORK_ID);
  });
});
