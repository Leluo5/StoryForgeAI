import { randomUUID } from 'node:crypto';
import type { DataSource, QueryRunner } from 'typeorm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  createIsolatedTestDatabase,
  dropIsolatedTestDatabase,
  testDatabaseUrl
} from '../../test/test-database';
import { createDataSource } from './data-source';
import { FeatureSettings1762800000600 } from './migrations/1762800000600-feature-settings';
import { SiteConfigEntity } from './site-config.entity';
import { SiteConfigService } from '../site-config/site-config.service';

// W28 T02 数据库级测试：功能设置迁移 1762800000600（技术方案 v0.2 §4.1 / §4.2）
// 覆盖：列类型与默认值、jsonb 对象 CHECK、实体映射、整实体保存不覆盖覆盖值（风险 2）、down/up 可逆。
// 走隔离库（全新 DROP+migrate），与共用主测试库的其余文件互不影响。

const ISOLATED_DB_NAME = 'storyforge_feature_settings_test';
const migration = new FeatureSettings1762800000600();

let source: DataSource;
let qr: QueryRunner;
let authorId: string;

async function queryRows<T>(sql: string, params: unknown[] = []): Promise<T[]> {
  return (await qr.query(sql, params)) as T[];
}

async function columnInfo(): Promise<{
  data_type: string;
  is_nullable: string;
  column_default: string | null;
} | null> {
  const rows = await queryRows<{ data_type: string; is_nullable: string; column_default: string | null }>(
    `SELECT data_type, is_nullable, column_default
       FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'site_config' AND column_name = 'feature_settings'`
  );
  return rows[0] ?? null;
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

async function expectPgError(promise: Promise<unknown>, code: string): Promise<void> {
  await expect(promise).rejects.toMatchObject({ code });
}

describe('W28 T02 功能设置迁移 1762800000600', () => {
  let siteConfigId: string;

  beforeAll(async () => {
    expect(testDatabaseUrl()).toMatch(/_test$/);
    const isolatedUrl = await createIsolatedTestDatabase(ISOLATED_DB_NAME);
    source = createDataSource(isolatedUrl);
    await source.initialize();
    await source.runMigrations();
    qr = source.createQueryRunner();
    const authors = await queryRows<{ id: string }>(
      `INSERT INTO authors (email, display_name, password_hash) VALUES ($1, 'W28', 'x') RETURNING id`,
      [`w28-t02-${randomUUID()}@test.local`]
    );
    authorId = authors[0]!.id;
    siteConfigId = randomUUID();
  }, 300_000);

  afterAll(async () => {
    if (qr) await qr.release();
    if (source?.isInitialized) await source.destroy();
    await dropIsolatedTestDatabase(ISOLATED_DB_NAME);
  }, 300_000);

  it('up：列存在、jsonb、NOT NULL、默认空对象，并带对象形状 CHECK', async () => {
    expect(await columnInfo()).toMatchObject({
      data_type: 'jsonb',
      is_nullable: 'NO'
    });
    expect((await columnInfo())?.column_default).toContain("'{}'::jsonb");
    expect(await constraintExists('ck_site_config_feature_settings_object')).toBe(true);
  });

  it('新记录默认写入空对象，且站点设置字段不受影响', async () => {
    await queryRows(`INSERT INTO site_config (id, author_id) VALUES ($1, $2)`, [siteConfigId, authorId]);
    const rows = await queryRows<{ feature_settings: unknown; site_name: string }>(
      `SELECT feature_settings, site_name FROM site_config WHERE id = $1`,
      [siteConfigId]
    );
    expect(rows[0]?.feature_settings).toEqual({});
    expect(rows[0]?.site_name).toBe('我的创作站');
  });

  it('CHECK：非对象（数组 / 标量 / null）被拒绝', async () => {
    await expectPgError(
      queryRows(`UPDATE site_config SET feature_settings = '[]'::jsonb WHERE id = $1`, [siteConfigId]),
      '23514'
    );
    await expectPgError(
      queryRows(`UPDATE site_config SET feature_settings = '"x"'::jsonb WHERE id = $1`, [siteConfigId]),
      '23514'
    );
    await expectPgError(
      queryRows(`UPDATE site_config SET feature_settings = 'null'::jsonb WHERE id = $1`, [siteConfigId]),
      '23514'
    );
  });

  it('实体可读写覆盖值', async () => {
    await queryRows(
      `UPDATE site_config SET feature_settings = $1::jsonb WHERE id = $2`,
      [JSON.stringify({ 'writing.autosave_delay_ms': 500 }), siteConfigId]
    );
    const entity = await source.getRepository(SiteConfigEntity).findOneByOrFail({ id: siteConfigId });
    expect(entity.feature_settings).toEqual({ 'writing.autosave_delay_ms': 500 });
  });

  it('站点设置更新不覆盖 feature_settings（风险 2）', async () => {
    await queryRows(
      `UPDATE site_config SET feature_settings = $1::jsonb WHERE id = $2`,
      [JSON.stringify({ 'writing.autosave_delay_ms': 800, 'interface.reduce_motion': true }), siteConfigId]
    );
    const service = new SiteConfigService(source);
    const updated = await service.updateConfig(authorId, { site_name: '新站名', theme: 'dark' });
    expect(updated.site_name).toBe('新站名');

    const rows = await queryRows<{ feature_settings: Record<string, unknown>; theme: string }>(
      `SELECT feature_settings, theme FROM site_config WHERE id = $1`,
      [siteConfigId]
    );
    expect(rows[0]?.theme).toBe('dark');
    expect(rows[0]?.feature_settings).toEqual({
      'writing.autosave_delay_ms': 800,
      'interface.reduce_motion': true
    });
  });

  it('down → up 可逆：删列不伤站点设置，重建后现有记录回到默认空对象', async () => {
    await migration.down(qr);
    expect(await columnInfo()).toBeNull();
    expect(await constraintExists('ck_site_config_feature_settings_object')).toBe(false);
    const preserved = await queryRows<{ site_name: string; theme: string }>(
      `SELECT site_name, theme FROM site_config WHERE id = $1`,
      [siteConfigId]
    );
    expect(preserved[0]).toMatchObject({ site_name: '新站名', theme: 'dark' });

    await migration.up(qr);
    expect(await columnInfo()).toMatchObject({ data_type: 'jsonb', is_nullable: 'NO' });
    expect(await constraintExists('ck_site_config_feature_settings_object')).toBe(true);
    const restored = await queryRows<{ feature_settings: unknown }>(
      `SELECT feature_settings FROM site_config WHERE id = $1`,
      [siteConfigId]
    );
    // 覆盖值随列删除，符合技术方案 §4.1「回滚前备份」
    expect(restored[0]?.feature_settings).toEqual({});
  }, 60_000);
});
