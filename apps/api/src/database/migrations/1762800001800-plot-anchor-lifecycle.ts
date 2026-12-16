import type { MigrationInterface, QueryRunner } from 'typeorm';

// W25b F4 §2.11 锚点后半程（剧情强化设计-2.8至2.13 §五）
// 1) plot_node_text_anchors 补失效/校验元信息三列（可选，旧行为不写）；
// 2) 新增 plot_anchor_events：validate / invalidate / rebind / detach 只追加，不覆盖历史。
export class PlotAnchorLifecycle1762800001800 implements MigrationInterface {
  name = 'PlotAnchorLifecycle1762800001800';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE plot_node_text_anchors
        ADD COLUMN IF NOT EXISTS invalidated_at timestamptz,
        ADD COLUMN IF NOT EXISTS last_verified_at timestamptz,
        ADD COLUMN IF NOT EXISTS verified_chapter_version int
    `);
    await queryRunner.query(`
      DO $$
      BEGIN
        IF NOT EXISTS (
          SELECT 1 FROM pg_constraint WHERE conname = 'ck_plot_node_text_anchor_verified_version'
        ) THEN
          ALTER TABLE plot_node_text_anchors
            ADD CONSTRAINT ck_plot_node_text_anchor_verified_version
            CHECK (verified_chapter_version IS NULL OR verified_chapter_version >= 0);
        END IF;
      END $$;
    `);
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS plot_anchor_events (
        id uuid PRIMARY KEY,
        anchor_id uuid NOT NULL,
        work_id uuid NOT NULL,
        action varchar(16) NOT NULL,
        from_pid varchar(36),
        to_pid varchar(36),
        chapter_id uuid NOT NULL,
        chapter_version int NOT NULL DEFAULT 0,
        reason varchar(40),
        actor_id uuid NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT fk_plot_anchor_event_anchor FOREIGN KEY (anchor_id)
          REFERENCES plot_node_text_anchors(id) ON DELETE CASCADE,
        CONSTRAINT fk_plot_anchor_event_work FOREIGN KEY (work_id)
          REFERENCES works(id) ON DELETE CASCADE,
        CONSTRAINT fk_plot_anchor_event_chapter FOREIGN KEY (chapter_id)
          REFERENCES chapters(id) ON DELETE CASCADE,
        CONSTRAINT ck_plot_anchor_event_action
          CHECK (action IN ('validate', 'invalidate', 'rebind', 'detach')),
        CONSTRAINT ck_plot_anchor_event_reason
          CHECK (reason IS NULL OR reason IN ('paragraph_missing', 'manual_detach', 'manual')),
        CONSTRAINT ck_plot_anchor_event_chapter_version CHECK (chapter_version >= 0)
      )
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS idx_plot_anchor_events_anchor
        ON plot_anchor_events(anchor_id, created_at)
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS idx_plot_anchor_events_work_action
        ON plot_anchor_events(work_id, action)
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS idx_pnta_work_status
        ON plot_node_text_anchors(work_id, status)
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX IF EXISTS idx_pnta_work_status`);
    await queryRunner.query(`DROP INDEX IF EXISTS idx_plot_anchor_events_work_action`);
    await queryRunner.query(`DROP INDEX IF EXISTS idx_plot_anchor_events_anchor`);
    await queryRunner.query(`DROP TABLE IF EXISTS plot_anchor_events`);
    await queryRunner.query(`
      ALTER TABLE plot_node_text_anchors
        DROP CONSTRAINT IF EXISTS ck_plot_node_text_anchor_verified_version,
        DROP COLUMN IF EXISTS verified_chapter_version,
        DROP COLUMN IF EXISTS last_verified_at,
        DROP COLUMN IF EXISTS invalidated_at
    `);
  }
}
