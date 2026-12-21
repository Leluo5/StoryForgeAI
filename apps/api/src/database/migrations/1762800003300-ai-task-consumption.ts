import type { MigrationInterface, QueryRunner } from 'typeorm';

// D-3 B2（有迁移）：`ai_tasks` 结果消费轴（接口契约 §10.A.5 / 卷 ED3 §二）。
// - consumed_at：非空表示结果已消费（首次 accept/dismiss/reject_via_panel 时间）。
// - consume_action：契约值域 accept | dismiss | reject_via_panel；未消费为 NULL。
// 只增列 + 约束 + 部分索引，不改已合入迁移；生命周期 status 轴不变
// （queued → running → succeeded | failed | cancelled），消费态由本迁移两列表达。
// 回填：已有 accepted revision_set（ai_set 且 resolved/partially_resolved 且至少一条 op status='accepted'）
// 的任务标记为已消费。历史未落库精确 accept 时间，consumed_at 以 revision_sets.created_at 近似。
// 索引：未消费结果按章节查询（ED3 §十二「补 consumed_* 列与部分索引」），仅覆盖 consumed_at IS NULL 的行。
export class AiTaskConsumption1762800003300 implements MigrationInterface {
  name = 'AiTaskConsumption1762800003300';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      'ALTER TABLE ai_tasks ADD COLUMN IF NOT EXISTS consumed_at timestamptz'
    );
    await queryRunner.query(
      'ALTER TABLE ai_tasks ADD COLUMN IF NOT EXISTS consume_action varchar(16)'
    );
    await queryRunner.query(`
      ALTER TABLE ai_tasks DROP CONSTRAINT IF EXISTS ai_tasks_consume_action_check;
      ALTER TABLE ai_tasks ADD CONSTRAINT ai_tasks_consume_action_check
        CHECK (consume_action IS NULL OR consume_action IN ('accept', 'dismiss', 'reject_via_panel'))
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS idx_ai_tasks_unconsumed
        ON ai_tasks (chapter_id)
        WHERE consumed_at IS NULL
    `);

    // 回填已接受任务：result 修订集存在且已有接受操作。
    // 不写 updated_at，避免回填改变既有排序/状态扫描语义。
    await queryRunner.query(`
      UPDATE ai_tasks AS task
      SET consumed_at = revision_set.created_at,
          consume_action = 'accept'
      FROM revision_sets AS revision_set
      WHERE task.result_revision_set_id = revision_set.id
        AND task.consumed_at IS NULL
        AND revision_set.ai_set = true
        AND revision_set.status IN ('resolved', 'partially_resolved')
        AND EXISTS (
          SELECT 1
          FROM jsonb_array_elements(revision_set.operations) AS operation
          WHERE operation->>'status' = 'accepted'
        )
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('DROP INDEX IF EXISTS idx_ai_tasks_unconsumed');
    await queryRunner.query(
      'ALTER TABLE ai_tasks DROP CONSTRAINT IF EXISTS ai_tasks_consume_action_check'
    );
    await queryRunner.query(
      'ALTER TABLE ai_tasks DROP COLUMN IF EXISTS consume_action'
    );
    await queryRunner.query(
      'ALTER TABLE ai_tasks DROP COLUMN IF EXISTS consumed_at'
    );
  }
}
