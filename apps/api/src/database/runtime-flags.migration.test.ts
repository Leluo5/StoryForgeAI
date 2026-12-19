import { randomUUID } from 'node:crypto';
import type { DataSource, QueryRunner } from 'typeorm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createIsolatedTestDatabase, dropIsolatedTestDatabase, testDatabaseUrl } from '../../test/test-database';
import { createDataSource } from './data-source';
import { RuntimeFlags1762800002700 } from './migrations/1762800002700-runtime-flags';

// 运行态开关迁移 1762800002700（技术方案 v1.0 §3.1）：两表 + CHECK + 部分唯一索引 + down 可逆。
// 走隔离库（全新 DROP+migrate），与共用主测试库的其它文件互不影响。

const ISOLATED_DB_NAME = 'storyforge_runtime_flags_test';
const migration = new RuntimeFlags1762800002700();

let source: DataSource;
let qr: QueryRunner;
let authorId: string;

async function queryRows<T>(sql: string, params: unknown[] = []): Promise<T[]> {
  return (await qr.query(sql, params)) as T[];
}

async function tableExists(name: string): Promise<boolean> {
  const rows = await queryRows<{ exists: boolean }>(
    `SELECT EXISTS (SELECT 1 FROM information_schema.tables
       WHERE table_schema = 'public' AND table_name = $1) AS exists`,
    [name]
  );
  return rows[0]?.exists === true;
}

async function indexExists(name: string): Promise<boolean> {
  const rows = await queryRows<{ exists: boolean }>(
    `SELECT EXISTS (SELECT 1 FROM pg_indexes
       WHERE schemaname = 'public' AND indexname = $1) AS exists`,
    [name]
  );
  return rows[0]?.exists === true;
}

/** QueryRunner 对 INSERT ... RETURNING 返回 [rows, count] */
function firstRow<T>(result: unknown): T {
  return (Array.isArray(result) && Array.isArray(result[0]) ? result[0][0] : (result as T[])[0]) as T;
}

async function insertFlag(overrides: Record<string, unknown> = {}): Promise<string> {
  const values = {
    id: randomUUID(),
    flag_key: 'PLOT_FORESHADOW',
    scope_type: 'global',
    scope_id: null,
    enabled: true,
    percent: null,
    reason: '迁移用例原因',
    created_by: authorId,
    ...overrides
  };
  const row = firstRow<{ id: string }>(
    await qr.query(
      `INSERT INTO runtime_flags (id, flag_key, scope_type, scope_id, enabled, percent, reason, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id`,
      [
        values.id,
        values.flag_key,
        values.scope_type,
        values.scope_id,
        values.enabled,
        values.percent,
        values.reason,
        values.created_by
      ]
    )
  );
  return row.id;
}

async function expectPgError(promise: Promise<unknown>, code: string): Promise<void> {
  await expect(promise).rejects.toMatchObject({ code });
}

describe('运行态开关迁移 1762800002700', () => {
  beforeAll(async () => {
    expect(testDatabaseUrl()).toMatch(/_test$/);
    const isolatedUrl = await createIsolatedTestDatabase(ISOLATED_DB_NAME);
    source = createDataSource(isolatedUrl);
    await source.initialize();
    await source.runMigrations();
    qr = source.createQueryRunner();
    const authors = (await qr.query(
      `INSERT INTO authors (email, display_name, password_hash) VALUES ($1, 'runtime-flags', 'x') RETURNING id`,
      [`runtime-flags-${randomUUID()}@test.local`]
    )) as { id: string }[];
    authorId = authors[0]!.id;
  }, 300_000);

  afterAll(async () => {
    if (qr) await qr.release();
    if (source?.isInitialized) await source.destroy();
    await dropIsolatedTestDatabase(ISOLATED_DB_NAME);
  }, 300_000);

  it('两张新表与索引存在，且不动既有表', async () => {
    expect(await tableExists('runtime_flags')).toBe(true);
    expect(await tableExists('runtime_flag_audits')).toBe(true);
    expect(await indexExists('uq_runtime_flags_active')).toBe(true);
    expect(await indexExists('idx_runtime_flag_audits_flag_created')).toBe(true);
    expect(await tableExists('site_config')).toBe(true);
  });

  it('CHECK：percent 越界 / reason 过短 / scope 与 scope_id 不匹配 / percent 非 author 均被拒', async () => {
    await expectPgError(
      insertFlag({ scope_type: 'author', scope_id: authorId, percent: 101 }),
      '23514'
    );
    await expectPgError(insertFlag({ reason: 'abc' }), '23514');
    await expectPgError(
      insertFlag({ scope_type: 'global', scope_id: authorId }),
      '23514'
    );
    await expectPgError(insertFlag({ scope_type: 'work' }), '23514');
    await expectPgError(
      insertFlag({ scope_type: 'work', scope_id: randomUUID(), percent: 30 }),
      '23514'
    );
  });

  it('部分唯一索引：同一键同作用域只允许一行生效；吊销后可再插', async () => {
    const first = await insertFlag({ reason: '第一条全局行' });
    // global 的 scope_id 为 NULL：NULLS NOT DISTINCT 保证仍然冲突
    await expectPgError(insertFlag({ reason: '重复全局行' }), '23505');

    await queryRows(`UPDATE runtime_flags SET revoked_at = now() WHERE id = $1`, [first]);
    const second = await insertFlag({ reason: '吊销后重开' });
    expect(second).not.toBe(first);

    // 不同 flag_key 不冲突
    await insertFlag({ flag_key: 'PLOT_TIMELINE', reason: '另一个键' });
    // 同键不同作用域不冲突
    await insertFlag({ flag_key: 'PLOT_TIMELINE', scope_type: 'work', scope_id: randomUUID(), reason: '作品维度' });
  });

  it('审计表：action / source / scope_type 受 CHECK 约束，只插入', async () => {
    const insertAudit = (action: string, source = 'api') =>
      qr.query(
        `INSERT INTO runtime_flag_audits (id, flag_key, action, source) VALUES ($1, 'PLOT_FORESHADOW', $2, $3)`,
        [randomUUID(), action, source]
      );
    await insertAudit('create');
    await insertAudit('reload');
    await expectPgError(insertAudit('delete'), '23514');
    await expectPgError(insertAudit('create', 'ui'), '23514');
    const rows = await queryRows<{ total: number }>(`SELECT count(*)::int AS total FROM runtime_flag_audits`);
    expect(rows[0]?.total).toBe(2);
  });

  it('down → up 可逆：两表被删除后重建为空', async () => {
    await migration.down(qr);
    expect(await tableExists('runtime_flags')).toBe(false);
    expect(await tableExists('runtime_flag_audits')).toBe(false);
    // 既有表不受影响
    expect(await tableExists('site_config')).toBe(true);

    await migration.up(qr);
    expect(await tableExists('runtime_flags')).toBe(true);
    const rows = await queryRows<{ total: number }>(`SELECT count(*)::int AS total FROM runtime_flags`);
    expect(rows[0]?.total).toBe(0);
  }, 60_000);
});
