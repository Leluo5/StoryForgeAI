import type { MigrationInterface, QueryRunner } from 'typeorm';

// W17 T04/T05 增量建树与差异合并（剧情强化设计 §3.2）
// 复用 plot_generate 草稿链路，不新增任务类型：草稿增加章节区间快照与差异快照两列。
// diff_json 由差异解析在首次预览时计算并落库，合并按差异项 id 选择；
// merge_key / merge_result 用于「重复提交同一差异幂等」，不改动既有草稿语义。
export class PlotGenerationDiff1762800000800 implements MigrationInterface {
  name = 'PlotGenerationDiff1762800000800';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE plot_generation_drafts
        ADD COLUMN IF NOT EXISTS source_range jsonb,
        ADD COLUMN IF NOT EXISTS diff_json jsonb,
        ADD COLUMN IF NOT EXISTS merge_key varchar(64),
        ADD COLUMN IF NOT EXISTS merge_result jsonb
    `);
    // 区间草稿按作品 + 创建时间查询（差异列表/清理），旧单章草稿同样受益
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS idx_plot_generation_draft_work_created
        ON plot_generation_drafts (work_id, created_at DESC)
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('DROP INDEX IF EXISTS idx_plot_generation_draft_work_created');
    await queryRunner.query(`
      ALTER TABLE plot_generation_drafts
        DROP COLUMN IF EXISTS source_range,
        DROP COLUMN IF EXISTS diff_json,
        DROP COLUMN IF EXISTS merge_key,
        DROP COLUMN IF EXISTS merge_result
    `);
  }
}
