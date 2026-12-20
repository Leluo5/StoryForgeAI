import type { MigrationInterface, QueryRunner } from 'typeorm';

// 接口契约 §5.7.5 库务 Job 消费（步 4 · K-Agent-2）：apply / dismiss 的消费状态。
// - consumed_at：首次 apply/dismiss 时间；未消费为 NULL。
// - consume_action：accept（apply 写 L0）/ dismiss（驳回不写库）；未消费为 NULL。
// 只增列，不改已合入迁移；状态机仍为 queued → running → succeeded | failed | cancelled，
// 不新增状态值（消费是成功的后置动作，由本表两列表达）。
export class KnowledgeJobConsumption1762800003100 implements MigrationInterface {
  name = 'KnowledgeJobConsumption1762800003100';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      'ALTER TABLE knowledge_jobs ADD COLUMN IF NOT EXISTS consumed_at timestamptz'
    );
    await queryRunner.query(
      'ALTER TABLE knowledge_jobs ADD COLUMN IF NOT EXISTS consume_action varchar(16)'
    );
    await queryRunner.query(`
      ALTER TABLE knowledge_jobs DROP CONSTRAINT IF EXISTS knowledge_jobs_consume_action_check;
      ALTER TABLE knowledge_jobs ADD CONSTRAINT knowledge_jobs_consume_action_check
        CHECK (consume_action IS NULL OR consume_action IN ('accept', 'dismiss'))
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      'ALTER TABLE knowledge_jobs DROP CONSTRAINT IF EXISTS knowledge_jobs_consume_action_check'
    );
    await queryRunner.query(
      'ALTER TABLE knowledge_jobs DROP COLUMN IF EXISTS consume_action'
    );
    await queryRunner.query(
      'ALTER TABLE knowledge_jobs DROP COLUMN IF EXISTS consumed_at'
    );
  }
}
