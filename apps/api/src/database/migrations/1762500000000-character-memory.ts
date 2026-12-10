import type { MigrationInterface, QueryRunner } from 'typeorm';

// RA-2 T01：角色记忆载体事件表 + 摘要表
// 设计见 docs/02-技术与架构/角色记忆载体技术方案.md §2.1、§2.2、§7
// 只增不改：事件 append-only（软删除用 deleted_at）；摘要按需重建（联合主键，重建 version+1）
export class CharacterMemory1762500000000 implements MigrationInterface {
  name = 'CharacterMemory1762500000000';

  async up(queryRunner: QueryRunner): Promise<void> {
    // 事件表：work_id + character_id 命名空间；chapter_id 可空（作品级事件）
    await queryRunner.query(`
      CREATE TABLE character_memory_events (
        id uuid PRIMARY KEY,
        work_id uuid NOT NULL REFERENCES works(id) ON DELETE CASCADE,
        character_id uuid NOT NULL REFERENCES characters(id) ON DELETE CASCADE,
        chapter_id uuid REFERENCES chapters(id) ON DELETE SET NULL,
        event_type varchar(16) NOT NULL CHECK (event_type IN ('experience', 'told', 'decision', 'relationship')),
        summary text NOT NULL CHECK (char_length(summary) BETWEEN 1 AND 200),
        source varchar(24) NOT NULL CHECK (source IN ('author_confirmed', 'import')),
        source_ref text,
        occurred_at timestamptz,
        created_at timestamptz NOT NULL DEFAULT now(),
        created_by uuid NOT NULL REFERENCES authors(id),
        deleted_at timestamptz
      )
    `);
    // 最近 N 条检索走此索引；chapter_id 关联章节检索；summary 全文索引（simple 分词，不接向量库）
    await queryRunner.query(`
      CREATE INDEX idx_character_memory_recent
        ON character_memory_events (work_id, character_id, created_at DESC)
    `);
    await queryRunner.query(`
      CREATE INDEX idx_character_memory_chapter
        ON character_memory_events (work_id, character_id, chapter_id)
    `);
    await queryRunner.query(`
      CREATE INDEX idx_character_memory_summary_fts
        ON character_memory_events USING GIN (to_tsvector('simple', summary))
    `);

    // 摘要表：按需重建，联合主键 (work_id, character_id)；重建失败保留旧摘要
    await queryRunner.query(`
      CREATE TABLE character_memory_summaries (
        work_id uuid NOT NULL REFERENCES works(id) ON DELETE CASCADE,
        character_id uuid NOT NULL REFERENCES characters(id) ON DELETE CASCADE,
        summary text NOT NULL CHECK (char_length(summary) <= 500),
        covered_count int NOT NULL CHECK (covered_count >= 0),
        version int NOT NULL CHECK (version >= 1),
        updated_at timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY (work_id, character_id)
      )
    `);
    await queryRunner.query(`
      CREATE INDEX idx_character_memory_summaries_lookup
        ON character_memory_summaries (work_id, character_id)
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('DROP TABLE IF EXISTS character_memory_summaries CASCADE');
    await queryRunner.query('DROP TABLE IF EXISTS character_memory_events CASCADE');
  }
}
