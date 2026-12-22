import type { MigrationInterface, QueryRunner } from 'typeorm';

// P1-12：评论锚点自动 orphan。正文变化后由后端回写失联原因与时间，
// 保留评论内容与作者，不物理删除；anchor 原文引用继续留在 jsonb 中供面板展示。
export class CommentAnchorOrphan1762800003500 implements MigrationInterface {
  name = 'CommentAnchorOrphan1762800003500';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE comment_threads
        ADD COLUMN IF NOT EXISTS anchor_orphaned_reason varchar(32),
        ADD COLUMN IF NOT EXISTS anchor_orphaned_at timestamptz
    `);
    await queryRunner.query(`
      ALTER TABLE comment_threads
        DROP CONSTRAINT IF EXISTS comment_threads_anchor_orphaned_reason_check
    `);
    await queryRunner.query(`
      ALTER TABLE comment_threads
        ADD CONSTRAINT comment_threads_anchor_orphaned_reason_check
        CHECK (
          anchor_orphaned_reason IS NULL
          OR anchor_orphaned_reason IN ('quote_missing', 'empty_quote', 'invalid_anchor')
        )
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE comment_threads
        DROP CONSTRAINT IF EXISTS comment_threads_anchor_orphaned_reason_check
    `);
    await queryRunner.query(`
      ALTER TABLE comment_threads
        DROP COLUMN IF EXISTS anchor_orphaned_at,
        DROP COLUMN IF EXISTS anchor_orphaned_reason
    `);
  }
}
