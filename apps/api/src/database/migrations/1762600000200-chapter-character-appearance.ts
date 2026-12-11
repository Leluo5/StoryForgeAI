import type { MigrationInterface, QueryRunner } from 'typeorm';

// RA-4 T01：章节出场表
// 设计见 docs/02-技术与架构/角色强化设计-RA-3至RA-5.md §3.3
// source 三选一（manual/roleMark/anchor）；confidence 0-1（手动为 1）；
// 联合唯一 (work_id, chapter_id, character_id) 去重；删除章节时置 deleted_at 软失效。
export class ChapterCharacterAppearance1762600000200 implements MigrationInterface {
  name = 'ChapterCharacterAppearance1762600000200';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE chapter_character_appearances (
        id uuid PRIMARY KEY,
        work_id uuid NOT NULL REFERENCES works(id) ON DELETE CASCADE,
        chapter_id uuid NOT NULL REFERENCES chapters(id) ON DELETE CASCADE,
        character_id uuid NOT NULL REFERENCES characters(id) ON DELETE CASCADE,
        source varchar(16) NOT NULL CHECK (source IN ('manual', 'roleMark', 'anchor')),
        confidence numeric(5, 4) NOT NULL DEFAULT 1 CHECK (confidence >= 0 AND confidence <= 1),
        deleted_at timestamptz,
        created_at timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT uq_chapter_character_appearances_chapter_character UNIQUE (work_id, chapter_id, character_id)
      )
    `);
    await queryRunner.query(
      'CREATE INDEX idx_chapter_character_appearances_chapter ON chapter_character_appearances (work_id, chapter_id)'
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('DROP TABLE IF EXISTS chapter_character_appearances CASCADE');
  }
}
