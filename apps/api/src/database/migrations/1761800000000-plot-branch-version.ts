import type { MigrationInterface, QueryRunner } from 'typeorm';

// M3c-4 分支与版本数据层：plot_branches + plot_versions + plot_nodes.branch_id
// 设计见 docs/04-功能交付档案/M3c-4-剧情增强/02-技术方案.md §2.1
// 顺序要点：先建 plot_branches（parent_node_id 指向已存在的 plot_nodes），
//          再给 plot_nodes 加 branch_id 指向 plot_branches；两表互指，按此顺序不产生循环依赖
export class PlotBranchVersion1761800000000 implements MigrationInterface {
  name = 'PlotBranchVersion1761800000000';

  async up(queryRunner: QueryRunner): Promise<void> {
    // 分支：挂载节点删除时级联删除分支；一级分支 parent_branch_id 为空
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS plot_branches (
        id uuid PRIMARY KEY,
        tree_id uuid NOT NULL REFERENCES plot_trees(id) ON DELETE CASCADE,
        parent_branch_id uuid REFERENCES plot_branches(id) ON DELETE CASCADE,
        parent_node_id uuid NOT NULL REFERENCES plot_nodes(id) ON DELETE CASCADE,
        name varchar(80) NOT NULL,
        sort_order integer NOT NULL DEFAULT 0,
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now()
      )
    `);
    await queryRunner.query(
      'CREATE INDEX IF NOT EXISTS idx_plot_branches_tree ON plot_branches(tree_id, parent_branch_id, sort_order)'
    );
    await queryRunner.query(
      'CREATE INDEX IF NOT EXISTS idx_plot_branches_mount ON plot_branches(parent_node_id)'
    );

    // 节点归属分支：branch_id 为空即主线节点；分支删除时节点级联删除
    await queryRunner.query('ALTER TABLE plot_nodes ADD COLUMN IF NOT EXISTS branch_id uuid');
    await queryRunner.query(`
      DO $$
      BEGIN
        IF EXISTS (
          SELECT 1 FROM information_schema.table_constraints
          WHERE constraint_name = 'fk_plot_nodes_branch'
        ) THEN
          ALTER TABLE plot_nodes DROP CONSTRAINT fk_plot_nodes_branch;
        END IF;
        ALTER TABLE plot_nodes ADD CONSTRAINT fk_plot_nodes_branch
          FOREIGN KEY (branch_id) REFERENCES plot_branches(id) ON DELETE CASCADE;
      END $$;
    `);
    await queryRunner.query(
      'CREATE INDEX IF NOT EXISTS idx_plot_nodes_branch ON plot_nodes(tree_id, branch_id, parent_id, sibling_order)'
    );

    // 版本：全树快照 + 差异摘要；created_by 为作者弱引用，不建外键（作者删除不删版本历史）
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS plot_versions (
        id uuid PRIMARY KEY,
        tree_id uuid NOT NULL REFERENCES plot_trees(id) ON DELETE CASCADE,
        version_no integer NOT NULL,
        parent_version_no integer,
        restored_from_version_no integer,
        change_type varchar(16) NOT NULL
          CHECK (change_type IN ('manual','auto','rollback')),
        note varchar(200) NOT NULL DEFAULT '',
        snapshot jsonb NOT NULL,
        diff_summary jsonb NOT NULL DEFAULT '{}',
        created_by uuid NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT uq_plot_versions_tree_no UNIQUE (tree_id, version_no)
      )
    `);
    await queryRunner.query(
      'CREATE INDEX IF NOT EXISTS idx_plot_versions_tree ON plot_versions(tree_id, version_no DESC)'
    );

    // 导出格式升到 v2（含分支与 branch_id）；存量行保留 1，导入按文件内版本判定
    await queryRunner.query('ALTER TABLE plot_trees ALTER COLUMN schema_version SET DEFAULT 2');
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    // 先撤 branch_id 外键与列，再删表：外键在被引用表存在时无法删表
    await queryRunner.query('DROP INDEX IF EXISTS idx_plot_nodes_branch');
    await queryRunner.query('ALTER TABLE plot_nodes DROP CONSTRAINT IF EXISTS fk_plot_nodes_branch');
    await queryRunner.query('ALTER TABLE plot_nodes DROP COLUMN IF EXISTS branch_id');
    await queryRunner.query('DROP TABLE IF EXISTS plot_versions');
    await queryRunner.query('DROP TABLE IF EXISTS plot_branches');
    await queryRunner.query('ALTER TABLE plot_trees ALTER COLUMN schema_version SET DEFAULT 1');
  }
}