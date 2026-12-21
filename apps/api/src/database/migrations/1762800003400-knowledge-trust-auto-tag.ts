import type { MigrationInterface, QueryRunner } from 'typeorm';

// D-6 作者级「信任自动标」（接口契约 §5.7.5、卷 D 写入策略、卷 G §3.5）。
// 复用作者级设置表 site_config（每作者一行，author_id 唯一），只增一个布尔列：
// - trust_auto_tag 默认 false（off）：`kb.auto_tag` 成功只产建议，须人工 apply；
// - true（on）：Job 成功后自动 apply 一次，且固定 tag_mode=merge_empty_only。
// 该列是作者偏好而非运行态灰度开关：不接 runtime_flags，不影响 kb.link_suggest / kb.consistency_check。
export class KnowledgeTrustAutoTag1762800003400 implements MigrationInterface {
  name = 'KnowledgeTrustAutoTag1762800003400';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      'ALTER TABLE site_config ADD COLUMN IF NOT EXISTS trust_auto_tag boolean NOT NULL DEFAULT false'
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('ALTER TABLE site_config DROP COLUMN IF EXISTS trust_auto_tag');
  }
}
