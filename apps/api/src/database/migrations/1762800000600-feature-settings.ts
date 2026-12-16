import type { MigrationInterface, QueryRunner } from 'typeorm';

// W28 T02 功能设置持久化（功能常量与设置面板技术方案 v0.2 §4.1）
// 不新建表：site_config 增加 feature_settings jsonb NOT NULL DEFAULT '{}'，只存作者覆盖值。
// 设置服务用列级 UPDATE 写入，避免整实体 save 覆盖站点信息；`GET /site-config` 不暴露该列。
// down 删列会连带删除作者覆盖值，回滚前需备份 site_config（技术方案 §4.1）。
export class FeatureSettings1762800000600 implements MigrationInterface {
  name = 'FeatureSettings1762800000600';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE site_config
        ADD COLUMN feature_settings jsonb NOT NULL DEFAULT '{}'::jsonb
    `);
    await queryRunner.query(`
      ALTER TABLE site_config
        ADD CONSTRAINT ck_site_config_feature_settings_object
        CHECK (jsonb_typeof(feature_settings) = 'object')
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      'ALTER TABLE site_config DROP CONSTRAINT IF EXISTS ck_site_config_feature_settings_object'
    );
    await queryRunner.query('ALTER TABLE site_config DROP COLUMN IF EXISTS feature_settings');
  }
}
