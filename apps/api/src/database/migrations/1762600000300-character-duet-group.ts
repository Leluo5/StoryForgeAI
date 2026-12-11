import type { MigrationInterface, QueryRunner } from 'typeorm';

// RA-5 T01：同场任务组表 + ai_tasks 的 GIN 索引
// 设计见 docs/02-技术与架构/角色强化设计-RA-3至RA-5.md §4.2
// character_ids 固定 2 个（CHECK 长度 = 2 兜底，第三人 400）；
// graph_version 对齐运行时 graphVersion；每角色一条 ai_tasks，关联写 input_summary。
// ai_tasks 没有 context 列，duetGroupId / characterId / graphVersion 一律写 input_summary。
export class CharacterDuetGroup1762600000300 implements MigrationInterface {
  name = 'CharacterDuetGroup1762600000300';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE duet_groups (
        id uuid PRIMARY KEY,
        work_id uuid NOT NULL REFERENCES works(id) ON DELETE CASCADE,
        chapter_id uuid NOT NULL REFERENCES chapters(id) ON DELETE CASCADE,
        character_ids uuid[] NOT NULL CHECK (cardinality(character_ids) = 2),
        status varchar(16) NOT NULL DEFAULT 'running'
          CHECK (status IN ('running', 'partial', 'merged', 'failed')),
        graph_version varchar(64) NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now()
      )
    `);
    await queryRunner.query(
      'CREATE INDEX idx_duet_groups_work_chapter ON duet_groups (work_id, chapter_id)'
    );
    // input_summary JSONB 反查（按 duetGroupId / characterId / graphVersion），避免全表扫
    await queryRunner.query('CREATE INDEX idx_ai_tasks_input_summary_gin ON ai_tasks USING GIN (input_summary)');
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('DROP INDEX IF EXISTS idx_ai_tasks_input_summary_gin');
    await queryRunner.query('DROP TABLE IF EXISTS duet_groups CASCADE');
  }
}
