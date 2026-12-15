import type { MigrationInterface, QueryRunner } from 'typeorm';

// M3c-6 T10：因果链 —— plot_links 增加 causal_type
// 设计见 docs/01-产品与设计/因果链体检设计.md §4.1（权威口径 v1.1，评审通过）。
//
// 【序号偏差说明】
//   设计稿 §4.1 原定 1762100002000，但该时间戳已被既有迁移占用，且需接在
//   1762800000100-plot-facts（读者信息差）之后，故本迁移使用 1762800000200，
//   文件名 1762800000200-plot-link-causal.ts、类名 PlotLinkCausal1762800000200。
//
// 【迁移步骤】只加列、CHECK 约束与部分索引，不改既有行（§九）：
//   1. ALTER TABLE plot_links ADD COLUMN causal_type varchar(16)
//   2. CHECK：NULL 或 cause / precondition / block
//   3. 部分索引 (tree_id, causal_type) WHERE causal_type IS NOT NULL
// 【down】删除索引、约束与列；不影响连线顺序与树结构，旧代码忽略新列。
export class PlotLinkCausal1762800000200 implements MigrationInterface {
  name = 'PlotLinkCausal1762800000200';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('ALTER TABLE plot_links ADD COLUMN causal_type varchar(16)');
    await queryRunner.query(`
      ALTER TABLE plot_links
        ADD CONSTRAINT ck_plot_link_causal_type CHECK (
          causal_type IS NULL
          OR causal_type IN ('cause','precondition','block')
        )
    `);
    await queryRunner.query(`
      CREATE INDEX idx_plot_links_causal
        ON plot_links (tree_id, causal_type)
        WHERE causal_type IS NOT NULL
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('DROP INDEX IF EXISTS idx_plot_links_causal');
    await queryRunner.query('ALTER TABLE plot_links DROP CONSTRAINT IF EXISTS ck_plot_link_causal_type');
    await queryRunner.query('ALTER TABLE plot_links DROP COLUMN IF EXISTS causal_type');
  }
}
