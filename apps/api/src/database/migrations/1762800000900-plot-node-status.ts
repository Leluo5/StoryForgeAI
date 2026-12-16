import type { MigrationInterface, QueryRunner } from 'typeorm';

// W17 T06 树的可观测性（剧情强化设计 §4.2）
// 不新增第二套状态机：derived_status 由 plot_node_text_anchors 推导，手改写 manual_status 并标记来源。
// 存量回填口径（与 plot-node-status.ts 的推导一致）：
//   无 active 锚点 → unwritten；有 active 且存在 invalid 锚点 → writing；其余有 active → written。
const CHECK_STATUS = `
  DO $$
  BEGIN
    IF NOT EXISTS (
      SELECT 1 FROM pg_constraint WHERE conname = 'plot_nodes_derived_status_check'
    ) THEN
      ALTER TABLE plot_nodes
        ADD CONSTRAINT plot_nodes_derived_status_check
        CHECK (derived_status IN ('unwritten', 'writing', 'written', 'finalized'));
    END IF;
    IF NOT EXISTS (
      SELECT 1 FROM pg_constraint WHERE conname = 'plot_nodes_manual_status_check'
    ) THEN
      ALTER TABLE plot_nodes
        ADD CONSTRAINT plot_nodes_manual_status_check
        CHECK (manual_status IS NULL OR manual_status IN ('unwritten', 'writing', 'written', 'finalized'));
    END IF;
    IF NOT EXISTS (
      SELECT 1 FROM pg_constraint WHERE conname = 'plot_nodes_status_source_check'
    ) THEN
      ALTER TABLE plot_nodes
        ADD CONSTRAINT plot_nodes_status_source_check
        CHECK (status_source IN ('derived', 'manual'));
    END IF;
  END $$;
`;

export class PlotNodeStatus1762800000900 implements MigrationInterface {
  name = 'PlotNodeStatus1762800000900';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE plot_nodes
        ADD COLUMN IF NOT EXISTS derived_status varchar(16) NOT NULL DEFAULT 'unwritten',
        ADD COLUMN IF NOT EXISTS manual_status varchar(16),
        ADD COLUMN IF NOT EXISTS status_source varchar(8) NOT NULL DEFAULT 'derived'
    `);
    await queryRunner.query(CHECK_STATUS);
    // 存量回填：按锚点推导，避免上线后旧节点全部显示「未落笔」
    await queryRunner.query(`
      UPDATE plot_nodes AS n
      SET derived_status = s.derived_status
      FROM (
        SELECT
          node_id,
          CASE
            WHEN count(*) FILTER (WHERE status = 'active') = 0 THEN 'unwritten'
            WHEN count(*) FILTER (WHERE status = 'invalid') > 0 THEN 'writing'
            ELSE 'written'
          END AS derived_status
        FROM plot_node_text_anchors
        GROUP BY node_id
      ) AS s
      WHERE n.id = s.node_id AND n.derived_status IS DISTINCT FROM s.derived_status
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE plot_nodes
        DROP CONSTRAINT IF EXISTS plot_nodes_derived_status_check,
        DROP CONSTRAINT IF EXISTS plot_nodes_manual_status_check,
        DROP CONSTRAINT IF EXISTS plot_nodes_status_source_check,
        DROP COLUMN IF EXISTS derived_status,
        DROP COLUMN IF EXISTS manual_status,
        DROP COLUMN IF EXISTS status_source
    `);
  }
}
