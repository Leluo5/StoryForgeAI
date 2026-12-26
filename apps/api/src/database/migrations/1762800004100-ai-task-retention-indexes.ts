import type { MigrationInterface, QueryRunner } from 'typeorm';

// 06 域批次 5（T5.3）· AI 任务保留清理索引
// 为「按任务 + 时间」与「按时间」分批删除提供访问路径：
//   - idx_ai_task_events_task_created：ai_task_events(task_id, created_at)
//   - idx_ai_tasks_created：ai_tasks(created_at)（终态已消费任务按时间清理）
// 既有索引（task_id, event_seq）保留用于 SSE 补取，不合并。
export class AiTaskRetentionIndexes1762800004100 implements MigrationInterface {
  name = 'AiTaskRetentionIndexes1762800004100';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS idx_ai_task_events_task_created
        ON ai_task_events(task_id, created_at ASC)
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS idx_ai_tasks_created
        ON ai_tasks(created_at ASC)
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('DROP INDEX IF EXISTS idx_ai_task_events_task_created');
    await queryRunner.query('DROP INDEX IF EXISTS idx_ai_tasks_created');
  }
}