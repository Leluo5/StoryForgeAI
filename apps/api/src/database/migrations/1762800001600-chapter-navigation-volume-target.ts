import type { MigrationInterface, QueryRunner } from 'typeorm';

// W21 / M3c-9 章节导航（02-技术方案 §2.1）
// 1) volumes 增加 word_target：卷头汇总「本卷 N 章 · 总字数 · 卷目标」。
// 2) chapters 增加 (work_id, position) 复合索引：导航聚合按卷序取章，避免排序全表扫。
// 说明：chapters 的 stage / word_target / last_edited_at / search_text 已在
// 1762800001500-chapter-navigation-meta 落地；本迁移只补方案中列出的卷目标与索引。
const CHECK_VOLUME_TARGET = `
  DO $$
  BEGIN
    IF NOT EXISTS (
      SELECT 1 FROM pg_constraint WHERE conname = 'volumes_word_target_check'
    ) THEN
      ALTER TABLE volumes
        ADD CONSTRAINT volumes_word_target_check CHECK (word_target >= 0);
    END IF;
  END $$;
`;

export class ChapterNavigationVolumeTarget1762800001600 implements MigrationInterface {
  name = 'ChapterNavigationVolumeTarget1762800001600';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE volumes
        ADD COLUMN IF NOT EXISTS word_target integer NOT NULL DEFAULT 0
    `);
    await queryRunner.query(CHECK_VOLUME_TARGET);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS idx_chapters_work_position
        ON chapters (work_id, position)
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('DROP INDEX IF EXISTS idx_chapters_work_position');
    await queryRunner.query(`
      ALTER TABLE volumes
        DROP CONSTRAINT IF EXISTS volumes_word_target_check,
        DROP COLUMN IF EXISTS word_target
    `);
  }
}
