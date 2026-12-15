import type { MigrationInterface, QueryRunner } from 'typeorm';

// M3c-6 T21 读者反馈关联表（读者反馈闭环设计 §4.1）
// 一条 reader_feedback 知识条目可挂单章或章节区间、多种信号；只读汇总，不改正文与剧情。
// 唯一约束用 COALESCE 把「结束章为空」归一为全零 uuid，保证单章区间不重复（RF-11）。
export class ReaderFeedbackLinks1762800000500 implements MigrationInterface {
  name = 'ReaderFeedbackLinks1762800000500';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE reader_feedback_links (
        id uuid PRIMARY KEY,
        work_id uuid NOT NULL,
        entry_id uuid NOT NULL,
        start_chapter_id uuid NOT NULL,
        end_chapter_id uuid,
        truncated boolean NOT NULL DEFAULT false,
        signal_kind varchar(16) NOT NULL,
        metric_value numeric(5,2),
        sample_size integer,
        note varchar(500) NOT NULL DEFAULT '',
        created_by uuid NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT fk_reader_link_work FOREIGN KEY (work_id)
          REFERENCES works(id) ON DELETE CASCADE,
        CONSTRAINT fk_reader_link_entry FOREIGN KEY (entry_id)
          REFERENCES knowledge_entries(id) ON DELETE CASCADE,
        CONSTRAINT fk_reader_link_start FOREIGN KEY (start_chapter_id)
          REFERENCES chapters(id) ON DELETE CASCADE,
        CONSTRAINT fk_reader_link_end FOREIGN KEY (end_chapter_id)
          REFERENCES chapters(id) ON DELETE SET NULL,
        CONSTRAINT ck_reader_link_kind CHECK (
          signal_kind IN ('drop_rate','retention','abandon_rate','sentiment','note')
        ),
        CONSTRAINT ck_reader_link_value CHECK (
          (signal_kind = 'note' AND metric_value IS NULL)
          OR (signal_kind <> 'note' AND metric_value IS NOT NULL)
        ),
        CONSTRAINT ck_reader_link_sample CHECK (
          sample_size IS NULL OR sample_size > 0
        )
      )
    `);
    await queryRunner.query(`
      CREATE UNIQUE INDEX uq_reader_link_identity
        ON reader_feedback_links (
          entry_id,
          start_chapter_id,
          COALESCE(end_chapter_id, '00000000-0000-0000-0000-000000000000'::uuid),
          signal_kind
        )
    `);
    await queryRunner.query(
      'CREATE INDEX idx_reader_links_work_start ON reader_feedback_links (work_id, start_chapter_id)'
    );
    await queryRunner.query('CREATE INDEX idx_reader_links_entry ON reader_feedback_links (entry_id)');

    // RF-09：结束章被删除时置 end_chapter_id=NULL 且 truncated=true，汇总跳过并提示重选。
    // 用 chapters 的 BEFORE DELETE 触发器显式标记，避免 AFTER UPDATE 触发器把「作者主动改为单章」也误标失效。
    await queryRunner.query(`
      CREATE OR REPLACE FUNCTION mark_reader_links_truncated() RETURNS trigger AS $$
      BEGIN
        UPDATE reader_feedback_links
           SET end_chapter_id = NULL,
               truncated = true,
               updated_at = now()
         WHERE end_chapter_id = OLD.id;
        RETURN OLD;
      END;
      $$ LANGUAGE plpgsql
    `);
    await queryRunner.query(`
      CREATE TRIGGER trg_chapter_reader_links_truncated
        BEFORE DELETE ON chapters
        FOR EACH ROW EXECUTE FUNCTION mark_reader_links_truncated()
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('DROP TRIGGER IF EXISTS trg_chapter_reader_links_truncated ON chapters');
    await queryRunner.query('DROP FUNCTION IF EXISTS mark_reader_links_truncated()');
    await queryRunner.query('DROP TABLE IF EXISTS reader_feedback_links');
  }
}
