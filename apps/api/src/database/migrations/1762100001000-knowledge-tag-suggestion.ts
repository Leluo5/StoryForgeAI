import type { MigrationInterface, QueryRunner } from 'typeorm';
import { KNOWLEDGE_JOB_KINDS, sqlStringList } from '../knowledge-enums';

// ============================================================================
// M3c-5 知识库增强 · T05 标签建议表
// 设计见 docs/04-功能交付档案/M3c-5-知识库增强/02-技术方案.md §2.2 / §2.3
//
// 表结构严格对齐 02 §2.2：
//   id / entry_id / owner_id / name / slug / category / confidence numeric(3,2) /
//   source(rule|llm|both) / reason / status(pending|accepted|ignored) / created_at / decided_at
// entry_id 外键级联删除；owner_id 冗余用于按作者清理与统计。
//
// 索引（02 §2.3）：
//   idx_knowledge_tag_suggestion_entry (entry_id, status, created_at DESC) —— 详情待处理建议
//   idx_knowledge_tag_suggestion_owner (owner_id, created_at DESC)         —— 统计与清理
//
// 同时按 02 §2.4「knowledge_jobs.kind 只扩枚举值，不改列」扩展作业类型 CHECK，
// 加入 tag_suggest（base 迁移的 CHECK 名称为 knowledge_jobs_kind_check）。
//
// down：删除 tag_suggest 作业（事件级联）→ 恢复 7 值 CHECK → 删除建议表。
// ============================================================================

// T05 之前的历史作业类型（用于 down 还原 CHECK）
const LEGACY_JOB_KINDS = [
  'ingest',
  'structure',
  'outline',
  'export_markdown',
  'export_backup',
  'import_markdown',
  'restore_backup'
] as const;

export class KnowledgeTagSuggestionMigration1762100001000 implements MigrationInterface {
  name = 'KnowledgeTagSuggestionMigration1762100001000';

  async up(queryRunner: QueryRunner): Promise<void> {
    // 幂等清理：避免重复演练残留（正式迁移仅执行一次）
    await queryRunner.query('DROP TABLE IF EXISTS knowledge_entry_tag_suggestions CASCADE');

    await queryRunner.query(`
      CREATE TABLE knowledge_entry_tag_suggestions (
        id uuid PRIMARY KEY,
        entry_id uuid NOT NULL,
        owner_id uuid NOT NULL,
        name varchar(40) NOT NULL,
        slug varchar(40) NOT NULL,
        category varchar(16) NOT NULL,
        confidence numeric(3,2) NOT NULL,
        source varchar(8) NOT NULL,
        reason varchar(200),
        status varchar(16) NOT NULL DEFAULT 'pending',
        created_at timestamptz NOT NULL DEFAULT now(),
        decided_at timestamptz,
        CONSTRAINT fk_knowledge_tag_suggestion_entry FOREIGN KEY (entry_id)
          REFERENCES knowledge_entries(id) ON DELETE CASCADE,
        CONSTRAINT ck_knowledge_tag_suggestion_status CHECK (
          status IN ('pending','accepted','ignored')
        ),
        CONSTRAINT ck_knowledge_tag_suggestion_source CHECK (
          source IN ('rule','llm','both')
        )
      )
    `);

    await queryRunner.query(
      `CREATE INDEX idx_knowledge_tag_suggestion_entry
         ON knowledge_entry_tag_suggestions (entry_id, status, created_at DESC)`
    );
    await queryRunner.query(
      `CREATE INDEX idx_knowledge_tag_suggestion_owner
         ON knowledge_entry_tag_suggestions (owner_id, created_at DESC)`
    );

    await queryRunner.query('ANALYZE knowledge_entry_tag_suggestions');

    // knowledge_jobs.kind 扩枚举：加入 tag_suggest（列不变）
    await queryRunner.query(`
      ALTER TABLE knowledge_jobs DROP CONSTRAINT IF EXISTS knowledge_jobs_kind_check;
      ALTER TABLE knowledge_jobs ADD CONSTRAINT knowledge_jobs_kind_check
        CHECK (kind IN (${sqlStringList(KNOWLEDGE_JOB_KINDS)}))
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    // 先清掉 tag_suggest 作业（事件表 ON DELETE CASCADE），否则无法恢复 7 值 CHECK
    await queryRunner.query(`DELETE FROM knowledge_jobs WHERE kind = 'tag_suggest'`);
    await queryRunner.query(`
      ALTER TABLE knowledge_jobs DROP CONSTRAINT IF EXISTS knowledge_jobs_kind_check;
      ALTER TABLE knowledge_jobs ADD CONSTRAINT knowledge_jobs_kind_check
        CHECK (kind IN (${sqlStringList(LEGACY_JOB_KINDS)}))
    `);
    await queryRunner.query('DROP TABLE IF EXISTS knowledge_entry_tag_suggestions CASCADE');
  }
}
