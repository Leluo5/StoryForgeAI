import type { MigrationInterface, QueryRunner } from 'typeorm';

// W19 T05 章节阶段流水线（工作台强化设计 §四）
// chapters 增加 stage_updated_at：记录阶段最近一次变更时间，供菜单/审计与回滚对账。
// 存量章节按 last_edited_at 回填（无则当前时间），不改变 stage 取值与既有约束。
export class ChapterStagePipeline1762800001700 implements MigrationInterface {
  name = 'ChapterStagePipeline1762800001700';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE chapters
        ADD COLUMN IF NOT EXISTS stage_updated_at timestamptz
    `);
    await queryRunner.query(`
      UPDATE chapters SET stage_updated_at = COALESCE(last_edited_at, now()) WHERE stage_updated_at IS NULL
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE chapters
        DROP COLUMN IF EXISTS stage_updated_at
    `);
  }
}
