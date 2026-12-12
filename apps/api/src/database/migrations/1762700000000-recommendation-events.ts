import type { MigrationInterface, QueryRunner } from 'typeorm';

// M-Rec-1 T01：推荐行为事件表
// 设计见 docs/04-功能交付档案/M-Rec-1-智能推荐/02-技术方案.md §三/§五、03-任务规划.md T01
// 事件 append-only（可丢、可批量）；不建 entry 外键，条目软删后统计仍可追溯。
// 读路径：近 24h cite/add_gen 降权、7 天 dismiss 屏蔽 → 按 (author_id, entry_id, event_type, created_at) 命中。
export class RecommendationEvents1762700000000 implements MigrationInterface {
  name = 'RecommendationEvents1762700000000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE recommendation_events (
        id uuid PRIMARY KEY,
        author_id uuid NOT NULL REFERENCES authors(id) ON DELETE CASCADE,
        work_id uuid NOT NULL REFERENCES works(id) ON DELETE CASCADE,
        entry_id uuid NOT NULL,
        event_type varchar(16) NOT NULL
          CHECK (event_type IN ('impress', 'cite', 'add_gen', 'open', 'dismiss')),
        chapter_id uuid,
        request_id varchar(64),
        position integer,
        created_at timestamptz NOT NULL DEFAULT now()
      )
    `);
    await queryRunner.query(
      `CREATE INDEX idx_recommendation_events_author_entry
         ON recommendation_events (author_id, entry_id, event_type, created_at DESC)`
    );
    await queryRunner.query(
      `CREATE INDEX idx_recommendation_events_work_created
         ON recommendation_events (work_id, created_at DESC)`
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('DROP INDEX IF EXISTS idx_recommendation_events_work_created');
    await queryRunner.query('DROP INDEX IF EXISTS idx_recommendation_events_author_entry');
    await queryRunner.query('DROP TABLE IF EXISTS recommendation_events CASCADE');
  }
}
