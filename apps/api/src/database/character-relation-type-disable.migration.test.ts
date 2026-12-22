import { randomUUID } from 'node:crypto';
import type { DataSource, QueryRunner } from 'typeorm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createIsolatedTestDatabase, dropIsolatedTestDatabase, testDatabaseUrl } from '../../test/test-database';
import { createDataSource } from './data-source';
import { CharacterRelationTypeDisable1762800003600 } from './migrations/1762800003600-character-relation-type-disable';
import { CharacterRelationTypeEntity } from './character-relation-type.entity';

// 批次 3 T3.1 数据库级测试：关系类型停用迁移 1762800003600
// 覆盖：is_disabled 列存在、NOT NULL、默认 false；存量行按默认值回填；
//       down 只删除本列、存量关系类型行保留；再 up 可重建且默认值不变。
// 走隔离库（全新 DROP+migrate），与共用主测试库的其余文件互不影响（见 test-database.ts 说明）。

const ISOLATED_DB_NAME = 'storyforge_relation_type_disable_test';
const migration = new CharacterRelationTypeDisable1762800003600();

let source: DataSource;
let qr: QueryRunner;
let workId: string;
let typeId: string;

async function queryRows<T>(sql: string, params: unknown[] = []): Promise<T[]> {
  return (await qr.query(sql, params)) as T[];
}

async function columnMeta(
  table: string,
  column: string
): Promise<{ is_nullable: string; column_default: string | null; data_type: string } | undefined> {
  const rows = await queryRows<{ is_nullable: string; column_default: string | null; data_type: string }>(
    `SELECT is_nullable, column_default, data_type FROM information_schema.columns
     WHERE table_schema = 'public' AND table_name = $1 AND column_name = $2`,
    [table, column]
  );
  return rows[0];
}

describe('批次 3 T3.1 关系类型停用迁移 1762800003600', () => {
  beforeAll(async () => {
    expect(testDatabaseUrl()).toMatch(/_test$/);
    const isolatedUrl = await createIsolatedTestDatabase(ISOLATED_DB_NAME);
    source = createDataSource(isolatedUrl);
    await source.initialize();
    await source.runMigrations();
    qr = source.createQueryRunner();

    const authorRows = await queryRows<{ id: string }>(
      `INSERT INTO authors (email, display_name, password_hash) VALUES ($1, '停用迁移', 'x') RETURNING id`,
      [`relation-type-disable-${randomUUID()}@test.local`]
    );
    const authorId = authorRows[0]!.id;
    workId = randomUUID();
    await queryRows(`INSERT INTO works (id, author_id, title) VALUES ($1, $2, '迁移测试作品')`, [workId, authorId]);
    typeId = randomUUID();
    // 迁移后写入的存量行：验证默认值回填与 down 时行保留
    await queryRows(
      `INSERT INTO character_relation_types
         (id, work_id, code, label, group_key, group_label, directed, reverse_label, is_builtin, sort_order)
       VALUES ($1, $2, 'kinship_spouse', '夫妻', 'kinship', '亲属', false, NULL, true, 10)`,
      [typeId, workId]
    );
  }, 300_000);

  afterAll(async () => {
    if (qr) await qr.release();
    if (source?.isInitialized) await source.destroy();
    await dropIsolatedTestDatabase(ISOLATED_DB_NAME);
  }, 300_000);

  it('up：is_disabled 为 boolean NOT NULL，默认 false，存量行回填 false', async () => {
    const meta = await columnMeta('character_relation_types', 'is_disabled');
    expect(meta?.is_nullable).toBe('NO');
    expect(meta?.data_type).toBe('boolean');
    expect(meta?.column_default).toBe('false');

    const rows = await queryRows<{ is_disabled: boolean }>(
      `SELECT is_disabled FROM character_relation_types WHERE id = $1`,
      [typeId]
    );
    expect(rows[0]?.is_disabled).toBe(false);
  });

  it('up 幂等可重跑，且不清空已停用状态', async () => {
    await queryRows(`UPDATE character_relation_types SET is_disabled = true WHERE id = $1`, [typeId]);
    await migration.up(qr);
    const rows = await queryRows<{ is_disabled: boolean }>(
      `SELECT is_disabled FROM character_relation_types WHERE id = $1`,
      [typeId]
    );
    expect(rows[0]?.is_disabled).toBe(true);
  });

  it('实体映射可读写 is_disabled', async () => {
    const repo = source.getRepository(CharacterRelationTypeEntity);
    const found = await repo.findOneByOrFail({ id: typeId });
    expect(found.is_disabled).toBe(true);
    found.is_disabled = false;
    expect((await repo.save(found)).is_disabled).toBe(false);
  });

  it('down：只删除 is_disabled 列，关系类型行保留；再 up 可重建', async () => {
    await migration.down(qr);
    expect(await columnMeta('character_relation_types', 'is_disabled')).toBeUndefined();
    const kept = await queryRows<{ count: string }>(
      `SELECT count(*)::text AS count FROM character_relation_types WHERE work_id = $1`,
      [workId]
    );
    expect(kept[0]?.count).toBe('1');

    await migration.up(qr);
    const meta = await columnMeta('character_relation_types', 'is_disabled');
    expect(meta?.is_nullable).toBe('NO');
    // 列回滚后重建，停用状态按默认值恢复（回滚前须确认无引用再执行 down）
    const rows = await queryRows<{ is_disabled: boolean }>(
      `SELECT is_disabled FROM character_relation_types WHERE id = $1`,
      [typeId]
    );
    expect(rows[0]?.is_disabled).toBe(false);
  });
});
