import type { MigrationInterface, QueryRunner } from 'typeorm';

// W25b F5 §2.12 草稿可追溯（剧情强化设计-2.8至2.13 §六）
// chapter_draft_origins：按段落 pid 记录当前来源与历史链（append-only + superseded_at）。
// 不复制正文、不保存 prompt；source_id 指向 AI 任务/修订集/导入批次，不建外键（可能来自未随包数据）。
export class ChapterDraftOrigins1762800001900 implements MigrationInterface {
  name = 'ChapterDraftOrigins1762800001900';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS chapter_draft_origins (
        id uuid PRIMARY KEY,
        work_id uuid NOT NULL,
        chapter_id uuid NOT NULL,
        paragraph_pid varchar(36) NOT NULL,
        source_type varchar(16) NOT NULL,
        source_id uuid,
        from_version int NOT NULL DEFAULT 0,
        to_version int NOT NULL DEFAULT 0,
        summary varchar(200) NOT NULL DEFAULT '',
        created_at timestamptz NOT NULL DEFAULT now(),
        superseded_at timestamptz,
        CONSTRAINT fk_chapter_draft_origin_work FOREIGN KEY (work_id)
          REFERENCES works(id) ON DELETE CASCADE,
        CONSTRAINT fk_chapter_draft_origin_chapter FOREIGN KEY (chapter_id)
          REFERENCES chapters(id) ON DELETE CASCADE,
        CONSTRAINT ck_chapter_draft_origin_source
          CHECK (source_type IN ('manual', 'ai_task', 'revision_set', 'import', 'rewrite')),
        CONSTRAINT ck_chapter_draft_origin_versions
          CHECK (from_version >= 0 AND to_version >= 0)
      )
    `);
    // 每段仅一条当前来源；历史行 superseded_at 非空不参与唯一
    await queryRunner.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS uq_chapter_draft_origins_current
        ON chapter_draft_origins(chapter_id, paragraph_pid)
        WHERE superseded_at IS NULL
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS idx_chapter_draft_origins_pid
        ON chapter_draft_origins(chapter_id, paragraph_pid, created_at DESC)
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS idx_chapter_draft_origins_work
        ON chapter_draft_origins(work_id, created_at DESC)
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX IF EXISTS idx_chapter_draft_origins_work`);
    await queryRunner.query(`DROP INDEX IF EXISTS idx_chapter_draft_origins_pid`);
    await queryRunner.query(`DROP INDEX IF EXISTS uq_chapter_draft_origins_current`);
    await queryRunner.query(`DROP TABLE IF EXISTS chapter_draft_origins`);
  }
}
