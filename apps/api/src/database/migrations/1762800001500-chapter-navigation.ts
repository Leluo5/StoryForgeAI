import type { MigrationInterface, QueryRunner } from 'typeorm';

// M3c-9 T01 章节导航聚合（章节导航强化设计 §2.2 / 技术方案 §2.1）
// 迁移只加列与索引：不改既有列语义，down 只回退本迁移新增项。
// 列口径：
//   chapters.stage        四态阶段（draft/revising/pending_publish/published），与发布态分列
//   chapters.word_target  章目标字数，0 表示未设目标（不显示进度点）
//   chapters.updated_at   最后编辑时间；导航「最后编辑」直接取列，不额外计算（02 §2.2）
//                         注：技术方案 §2.1 列出的必需列不含 updated_at，但 §2.2 明确要求
//                         「直接取列」，而 chapters 建表以来从未有该列，故本迁移补齐（仍属只加列）。
//   volumes.word_target   卷目标字数，0 表示未设目标（卷汇总只显示）
// 索引口径：聚合接口按卷序取章、按章分组计数，均为固定查询次数，避免排序全表扫。
const CHAPTER_STAGE_CHECK = `
  DO $$
  BEGIN
    IF NOT EXISTS (
      SELECT 1 FROM pg_constraint WHERE conname = 'chapters_stage_check'
    ) THEN
      ALTER TABLE chapters
        ADD CONSTRAINT chapters_stage_check
        CHECK (stage IN ('draft', 'revising', 'pending_publish', 'published'));
    END IF;
  END $$;
`;

const WORD_TARGET_CHECK = `
  DO $$
  BEGIN
    IF NOT EXISTS (
      SELECT 1 FROM pg_constraint WHERE conname = 'chapters_word_target_check'
    ) THEN
      ALTER TABLE chapters
        ADD CONSTRAINT chapters_word_target_check CHECK (word_target >= 0);
    END IF;
    IF NOT EXISTS (
      SELECT 1 FROM pg_constraint WHERE conname = 'volumes_word_target_check'
    ) THEN
      ALTER TABLE volumes
        ADD CONSTRAINT volumes_word_target_check CHECK (word_target >= 0);
    END IF;
  END $$;
`;

export class ChapterNavigation1762800001500 implements MigrationInterface {
  name = 'ChapterNavigation1762800001500';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE chapters
        ADD COLUMN IF NOT EXISTS stage varchar(16) NOT NULL DEFAULT 'draft',
        ADD COLUMN IF NOT EXISTS word_target integer NOT NULL DEFAULT 0,
        ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now()
    `);
    await queryRunner.query(`
      ALTER TABLE volumes
        ADD COLUMN IF NOT EXISTS word_target integer NOT NULL DEFAULT 0
    `);
    await queryRunner.query(CHAPTER_STAGE_CHECK);
    await queryRunner.query(WORD_TARGET_CHECK);
    // 聚合按 (work_id, position) 取章：既有 idx_chapters_volume_position 以 volume_id 开头，覆盖不到
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS idx_chapters_work_position ON chapters (work_id, position)
    `);
    // 未处理修订按章分组计数（既有 idx_revision_sets_chapter 为 (chapter_id, created_at DESC)，不含 status）
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS idx_revision_sets_chapter_status ON revision_sets (chapter_id, status)
    `);
    // 评论按章分组计数（既有 idx_comment_threads_chapter 为 (chapter_id, created_at ASC)，不含 status）
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS idx_comment_threads_chapter_status ON comment_threads (chapter_id, status)
    `);
    // todos 的 (work_id, status) 已在 1760000000000-revision-base 建为 idx_todos_work，不重复建。
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    // 索引均为本迁移独立命名，IF EXISTS 只回退本迁移新增项，不误删既有索引
    await queryRunner.query('DROP INDEX IF EXISTS idx_comment_threads_chapter_status');
    await queryRunner.query('DROP INDEX IF EXISTS idx_revision_sets_chapter_status');
    await queryRunner.query('DROP INDEX IF EXISTS idx_chapters_work_position');
    await queryRunner.query(`
      ALTER TABLE volumes
        DROP CONSTRAINT IF EXISTS volumes_word_target_check,
        DROP COLUMN IF EXISTS word_target
    `);
    await queryRunner.query(`
      ALTER TABLE chapters
        DROP CONSTRAINT IF EXISTS chapters_word_target_check,
        DROP CONSTRAINT IF EXISTS chapters_stage_check,
        DROP COLUMN IF EXISTS updated_at,
        DROP COLUMN IF EXISTS word_target,
        DROP COLUMN IF EXISTS stage
    `);
  }
}
