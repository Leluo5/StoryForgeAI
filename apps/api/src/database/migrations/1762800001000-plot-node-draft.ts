import type { MigrationInterface, QueryRunner } from 'typeorm';

// W17 T08 节点到正文（剧情强化设计 §五）
// 只加列：plot_node_text_anchors.source 标记锚点来源，手工建立为 manual，起草接受回写为 draft。
// 历史锚点一律回填 manual；down 完整回退，不影响既有锚点数据。
const CHECK_SOURCE = `
  DO $$
  BEGIN
    IF NOT EXISTS (
      SELECT 1 FROM pg_constraint WHERE conname = 'chk_pnta_source'
    ) THEN
      ALTER TABLE plot_node_text_anchors
        ADD CONSTRAINT chk_pnta_source
        CHECK (source IN ('manual', 'draft'));
    END IF;
  END $$;
`;

export class PlotNodeDraft1762800001000 implements MigrationInterface {
  name = 'PlotNodeDraft1762800001000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE plot_node_text_anchors
        ADD COLUMN IF NOT EXISTS source varchar(16) NOT NULL DEFAULT 'manual'
    `);
    await queryRunner.query(CHECK_SOURCE);
    // 起草接受回写后按节点查来源；手工锚点占多数，不单独建部分索引
    await queryRunner.query(
      'CREATE INDEX IF NOT EXISTS idx_pnta_source ON plot_node_text_anchors(node_id, source)'
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('DROP INDEX IF EXISTS idx_pnta_source');
    await queryRunner.query(`
      ALTER TABLE plot_node_text_anchors
        DROP CONSTRAINT IF EXISTS chk_pnta_source,
        DROP COLUMN IF EXISTS source
    `);
  }
}
