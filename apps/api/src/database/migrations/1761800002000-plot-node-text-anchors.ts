import type { MigrationInterface, QueryRunner } from 'typeorm';

// M3c-4 剧情节点-正文段落锚点表
// 列、约束、索引按 docs/01-产品与设计/剧情节点与正文段落关联设计.md §3.1 原样落地
// 设计见 docs/04-功能交付档案/M3c-4-剧情增强/02-技术方案.md §2.3
export class PlotNodeTextAnchors1761800002000 implements MigrationInterface {
  name = 'PlotNodeTextAnchors1761800002000';

  async up(queryRunner: QueryRunner): Promise<void> {
    // 多对多：同一段落可被多个节点引用，节点可跨章节关联
    // 只存 paragraph_pid + excerpt 快照，正文零写入
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS plot_node_text_anchors (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        work_id uuid NOT NULL REFERENCES works(id) ON DELETE CASCADE,
        tree_id uuid NOT NULL REFERENCES plot_trees(id) ON DELETE CASCADE,
        node_id uuid NOT NULL REFERENCES plot_nodes(id) ON DELETE CASCADE,
        chapter_id uuid NOT NULL REFERENCES chapters(id) ON DELETE CASCADE,
        paragraph_pid varchar(36) NOT NULL,
        excerpt varchar(120) NOT NULL DEFAULT '',
        status varchar(16) NOT NULL DEFAULT 'active',
        invalid_reason varchar(40),
        created_by uuid NOT NULL REFERENCES authors(id),
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT chk_pnta_status CHECK (status IN ('active', 'invalid')),
        CONSTRAINT uq_pnta UNIQUE (node_id, chapter_id, paragraph_pid)
      )
    `);
    await queryRunner.query(
      'CREATE INDEX IF NOT EXISTS idx_pnta_node ON plot_node_text_anchors(node_id, status)'
    );
    // 反查「这一段被哪些节点引用」
    await queryRunner.query(
      'CREATE INDEX IF NOT EXISTS idx_pnta_para ON plot_node_text_anchors(chapter_id, paragraph_pid)'
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('DROP TABLE IF EXISTS plot_node_text_anchors');
  }
}