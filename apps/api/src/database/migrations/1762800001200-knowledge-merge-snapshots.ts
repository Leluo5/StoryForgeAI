import type { MigrationInterface, QueryRunner } from 'typeorm';

// W18 T02 合并快照表（知识库强化设计-P1P2 §2.1 / §2.3）
// 接受合并时写入：来源条目全量快照 + 迁移清单（标签 / 引用 / 关联 id），保留 30 天供撤销；
// 路径：POST /knowledge/entries/:id/merge/undo 按 target_entry_id 取最近一条未撤销快照。
// 注意：source_entry_id / target_entry_id 不建外键——来源条目被彻底删除时快照仍需留存，
// 撤销时由服务层返回 409（来源已不可恢复），而不是随条目级联丢历史。
const UP = `
  CREATE TABLE IF NOT EXISTS knowledge_merge_snapshots (
    id uuid PRIMARY KEY,
    suggestion_id uuid NOT NULL REFERENCES knowledge_merge_suggestions(id) ON DELETE CASCADE,
    author_id uuid NOT NULL REFERENCES authors(id) ON DELETE CASCADE,
    source_entry_id uuid NOT NULL,
    target_entry_id uuid NOT NULL,
    snapshot jsonb NOT NULL,
    merged_at timestamptz NOT NULL DEFAULT now(),
    undo_expires_at timestamptz NOT NULL,
    undone_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
  );

  -- 一条建议只产生一份快照（接受后不可重复接受）
  CREATE UNIQUE INDEX IF NOT EXISTS uq_knowledge_merge_snapshot_suggestion
    ON knowledge_merge_snapshots (suggestion_id);

  -- 撤销入口：按 (作者, 目标条目) 取最近一条未撤销快照
  CREATE INDEX IF NOT EXISTS idx_knowledge_merge_snapshot_target
    ON knowledge_merge_snapshots (author_id, target_entry_id, undo_expires_at)
    WHERE undone_at IS NULL;
`;

export class KnowledgeMergeSnapshots1762800001200 implements MigrationInterface {
  name = 'KnowledgeMergeSnapshots1762800001200';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(UP);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('DROP TABLE IF EXISTS knowledge_merge_snapshots CASCADE');
  }
}
