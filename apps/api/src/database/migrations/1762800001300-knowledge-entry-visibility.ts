import type { MigrationInterface, QueryRunner } from 'typeorm';

// W18 T06 作品私有条目（知识库强化设计-P1P2 §四）
// knowledge_entries 增 visibility（global 默认 / work 作品私有）与 home_work_id（所属作品）。
// 回填：既有作品库条目（library_scope='work'）→ visibility='work' + home_work_id=work_id；
// 全局库条目保持 global。home_work_id 外键 ON DELETE SET NULL：作品被删除时不静默丢条目，
// 条目仍在（作者可在回收站/维护入口转全局），只是不再归属任何作品。
const UP = `
  ALTER TABLE knowledge_entries
    ADD COLUMN IF NOT EXISTS visibility varchar(8) NOT NULL DEFAULT 'global';

  ALTER TABLE knowledge_entries
    ADD COLUMN IF NOT EXISTS home_work_id uuid NULL REFERENCES works(id) ON DELETE SET NULL;

  UPDATE knowledge_entries
     SET visibility = 'work', home_work_id = work_id
   WHERE library_scope = 'work'
     AND (visibility <> 'work' OR home_work_id IS DISTINCT FROM work_id);

  DO $$
  BEGIN
    IF NOT EXISTS (
      SELECT 1 FROM pg_constraint WHERE conname = 'knowledge_entries_visibility_check'
    ) THEN
      ALTER TABLE knowledge_entries
        ADD CONSTRAINT knowledge_entries_visibility_check
        CHECK (visibility IN ('global', 'work'));
    END IF;
  END $$;

  CREATE INDEX IF NOT EXISTS idx_knowledge_entries_owner_visibility
    ON knowledge_entries (owner_id, visibility);

  CREATE INDEX IF NOT EXISTS idx_knowledge_entries_home_work_visibility
    ON knowledge_entries (home_work_id, visibility);
`;

export class KnowledgeEntryVisibility1762800001300 implements MigrationInterface {
  name = 'KnowledgeEntryVisibility1762800001300';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(UP);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('DROP INDEX IF EXISTS idx_knowledge_entries_home_work_visibility');
    await queryRunner.query('DROP INDEX IF EXISTS idx_knowledge_entries_owner_visibility');
    await queryRunner.query(
      'ALTER TABLE knowledge_entries DROP CONSTRAINT IF EXISTS knowledge_entries_visibility_check'
    );
    await queryRunner.query('ALTER TABLE knowledge_entries DROP COLUMN IF EXISTS home_work_id');
    await queryRunner.query('ALTER TABLE knowledge_entries DROP COLUMN IF EXISTS visibility');
  }
}
