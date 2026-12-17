import type { MigrationInterface, QueryRunner } from 'typeorm';

// W17 T08 节点到正文（剧情强化设计 §五 5.2）
// 锚点增加来源标记：manual（正文选区 / 节点详情手工关联）| draft（节点「起草本章」接受后回写）。
// 存量锚点一律视为 manual，旧读取行为不变。
const CHECK_SOURCE = `
  DO $$
  BEGIN
    IF NOT EXISTS (
      SELECT 1 FROM pg_constraint WHERE conname = 'plot_node_text_anchors_source_check'
    ) THEN
      ALTER TABLE plot_node_text_anchors
        ADD CONSTRAINT plot_node_text_anchors_source_check
        CHECK (source IN ('manual', 'draft'));
    END IF;
  END $$;
`;

export class PlotNodeTextAnchorSource1762800001400 implements MigrationInterface {
  name = 'PlotNodeTextAnchorSource1762800001400';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE plot_node_text_anchors
        ADD COLUMN IF NOT EXISTS source varchar(16) NOT NULL DEFAULT 'manual'
    `);
    await queryRunner.query(CHECK_SOURCE);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE plot_node_text_anchors
        DROP CONSTRAINT IF EXISTS plot_node_text_anchors_source_check,
        DROP COLUMN IF EXISTS source
    `);
  }
}
