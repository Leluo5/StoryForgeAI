import type { MigrationInterface, QueryRunner } from 'typeorm';

// W18 T01 条目生命周期：合并建议表（知识库强化设计-P1P2 §2.2）
// 只建议不自动合并：相似度任务写入 pending，作者在 T02 接受/忽略；
// 一条建议 30 天过期（expires_at），过期由服务层扫描置 expired，不删除历史。
const UP = `
  CREATE TABLE IF NOT EXISTS knowledge_merge_suggestions (
    id uuid PRIMARY KEY,
    author_id uuid NOT NULL REFERENCES authors(id) ON DELETE CASCADE,
    source_entry_id uuid NOT NULL REFERENCES knowledge_entries(id) ON DELETE CASCADE,
    target_entry_id uuid NOT NULL REFERENCES knowledge_entries(id) ON DELETE CASCADE,
    score numeric(5, 4) NOT NULL,
    status varchar(16) NOT NULL DEFAULT 'pending',
    expires_at timestamptz NOT NULL DEFAULT (now() + interval '30 days'),
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
  );

  DO $$
  BEGIN
    IF NOT EXISTS (
      SELECT 1 FROM pg_constraint WHERE conname = 'knowledge_merge_suggestions_status_check'
    ) THEN
      ALTER TABLE knowledge_merge_suggestions
        ADD CONSTRAINT knowledge_merge_suggestions_status_check
        CHECK (status IN ('pending', 'accepted', 'ignored', 'expired'));
    END IF;
    IF NOT EXISTS (
      SELECT 1 FROM pg_constraint WHERE conname = 'knowledge_merge_suggestions_pair_check'
    ) THEN
      ALTER TABLE knowledge_merge_suggestions
        ADD CONSTRAINT knowledge_merge_suggestions_pair_check
        CHECK (source_entry_id <> target_entry_id);
    END IF;
    IF NOT EXISTS (
      SELECT 1 FROM pg_constraint WHERE conname = 'knowledge_merge_suggestions_score_check'
    ) THEN
      ALTER TABLE knowledge_merge_suggestions
        ADD CONSTRAINT knowledge_merge_suggestions_score_check
        CHECK (score >= 0 AND score <= 1);
    END IF;
  END $$;

  -- 同一对条目只保留一条待处理建议；已接受/忽略后允许重新生成（决策留痕）
  CREATE UNIQUE INDEX IF NOT EXISTS uq_knowledge_merge_suggestion_pending
    ON knowledge_merge_suggestions (author_id, source_entry_id, target_entry_id)
    WHERE status = 'pending';

  CREATE INDEX IF NOT EXISTS idx_knowledge_merge_suggestion_author
    ON knowledge_merge_suggestions (author_id, status, expires_at);

  CREATE INDEX IF NOT EXISTS idx_knowledge_merge_suggestion_source
    ON knowledge_merge_suggestions (source_entry_id);

  CREATE INDEX IF NOT EXISTS idx_knowledge_merge_suggestion_target
    ON knowledge_merge_suggestions (target_entry_id);
`;

export class KnowledgeMergeSuggestions1762800001000 implements MigrationInterface {
  name = 'KnowledgeMergeSuggestions1762800001000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(UP);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('DROP TABLE IF EXISTS knowledge_merge_suggestions CASCADE');
  }
}
