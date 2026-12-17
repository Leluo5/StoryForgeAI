import type { MigrationInterface, QueryRunner } from 'typeorm';

// W25a F1 §2.8 伏笔台账（剧情强化设计-2.8至2.13 §二）
// plot_foreshadows：伏笔主表；plot_foreshadow_events：append-only 事件。
// 产品口径：单作品硬上限 500（服务层事务内 count 校验，不做 DB CHECK）；
//   逾期按全书跨卷最大章节 position 实时计算，不持久化章序。
// 删除策略：work CASCADE、node SET NULL、chapter SET NULL；事件不随章节删除级联，
//   章节删除后由 chapter_title_snapshot 保留「在哪一章」。
export class PlotForeshadows1762800002100 implements MigrationInterface {
  name = 'PlotForeshadows1762800002100';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS plot_foreshadows (
        id uuid PRIMARY KEY,
        work_id uuid NOT NULL,
        node_id uuid,
        title varchar(120) NOT NULL,
        summary varchar(300) NOT NULL DEFAULT '',
        importance varchar(4) NOT NULL DEFAULT 'P1',
        status varchar(16) NOT NULL DEFAULT 'planted',
        expected_payoff_chapter_id uuid,
        created_by uuid NOT NULL,
        version integer NOT NULL DEFAULT 1,
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT fk_plot_foreshadow_work FOREIGN KEY (work_id)
          REFERENCES works(id) ON DELETE CASCADE,
        CONSTRAINT fk_plot_foreshadow_node FOREIGN KEY (node_id)
          REFERENCES plot_nodes(id) ON DELETE SET NULL,
        CONSTRAINT fk_plot_foreshadow_chapter FOREIGN KEY (expected_payoff_chapter_id)
          REFERENCES chapters(id) ON DELETE SET NULL,
        CONSTRAINT fk_plot_foreshadow_author FOREIGN KEY (created_by)
          REFERENCES authors(id) ON DELETE CASCADE,
        CONSTRAINT ck_plot_foreshadow_importance CHECK (importance IN ('P0','P1','P2')),
        CONSTRAINT ck_plot_foreshadow_status CHECK (
          status IN ('planted','reinforced','paid_off','abandoned')
        )
      )
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS idx_plot_foreshadows_work_status
        ON plot_foreshadows(work_id, status)
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS idx_plot_foreshadows_work_payoff
        ON plot_foreshadows(work_id, expected_payoff_chapter_id)
    `);

    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS plot_foreshadow_events (
        id uuid PRIMARY KEY,
        work_id uuid NOT NULL,
        foreshadow_id uuid NOT NULL,
        kind varchar(16) NOT NULL,
        chapter_id uuid,
        chapter_title_snapshot varchar(200) NOT NULL DEFAULT '',
        paragraph_pid varchar(36),
        note varchar(300) NOT NULL DEFAULT '',
        created_by uuid NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT fk_plot_foreshadow_event_work FOREIGN KEY (work_id)
          REFERENCES works(id) ON DELETE CASCADE,
        CONSTRAINT fk_plot_foreshadow_event_foreshadow FOREIGN KEY (foreshadow_id)
          REFERENCES plot_foreshadows(id) ON DELETE CASCADE,
        CONSTRAINT fk_plot_foreshadow_event_chapter FOREIGN KEY (chapter_id)
          REFERENCES chapters(id) ON DELETE SET NULL,
        CONSTRAINT fk_plot_foreshadow_event_author FOREIGN KEY (created_by)
          REFERENCES authors(id) ON DELETE CASCADE,
        CONSTRAINT ck_plot_foreshadow_event_kind CHECK (
          kind IN ('planted','reinforced','paid_off','abandoned')
        )
      )
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS idx_plot_foreshadow_events_foreshadow
        ON plot_foreshadow_events(foreshadow_id, created_at)
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS idx_plot_foreshadow_events_work_chapter
        ON plot_foreshadow_events(work_id, chapter_id)
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('DROP INDEX IF EXISTS idx_plot_foreshadow_events_work_chapter');
    await queryRunner.query('DROP INDEX IF EXISTS idx_plot_foreshadow_events_foreshadow');
    await queryRunner.query('DROP TABLE IF EXISTS plot_foreshadow_events CASCADE');
    await queryRunner.query('DROP INDEX IF EXISTS idx_plot_foreshadows_work_payoff');
    await queryRunner.query('DROP INDEX IF EXISTS idx_plot_foreshadows_work_status');
    await queryRunner.query('DROP TABLE IF EXISTS plot_foreshadows CASCADE');
  }
}
