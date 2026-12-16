import type { MigrationInterface, QueryRunner } from 'typeorm';

// W17 T01 分叉推衍（剧情强化设计 §2.2）
// 分叉挂在会话的暂停步骤上：每步 ≤3（fork_index 1–3），会话累计由服务层限制 ≤12。
// 设计稿 result_revision_id 由结果快照字段承载：推衍结果不产生章节正文修订（版本只存结构），
// 正文落笔仍走 M-Ed-2 / M2 修订链路。
// status: draft / running / ready / adopted / discarded；生成失败回落 draft 并写 last_error。
export class PlotDeriveForks1762800000700 implements MigrationInterface {
  name = 'PlotDeriveForks1762800000700';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE plot_derive_forks (
        id uuid PRIMARY KEY,
        session_id uuid NOT NULL,
        parent_step_id uuid NOT NULL,
        fork_index integer NOT NULL,
        fork_label varchar(40) NOT NULL,
        status varchar(16) NOT NULL DEFAULT 'draft',
        result_content text,
        result_event jsonb,
        result_new_characters jsonb NOT NULL DEFAULT '[]',
        result_branches jsonb NOT NULL DEFAULT '[]',
        result_task_id uuid,
        last_error jsonb,
        adopted_node_id uuid,
        adopted_branch_id uuid,
        adopted_at timestamptz,
        created_by uuid NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT fk_plot_fork_session FOREIGN KEY (session_id)
          REFERENCES derivation_sessions(id) ON DELETE CASCADE,
        CONSTRAINT fk_plot_fork_parent_step FOREIGN KEY (parent_step_id)
          REFERENCES derivation_steps(id) ON DELETE CASCADE,
        CONSTRAINT fk_plot_fork_task FOREIGN KEY (result_task_id)
          REFERENCES ai_tasks(id) ON DELETE SET NULL,
        CONSTRAINT fk_plot_fork_adopted_node FOREIGN KEY (adopted_node_id)
          REFERENCES plot_nodes(id) ON DELETE SET NULL,
        CONSTRAINT ck_plot_fork_index CHECK (fork_index BETWEEN 1 AND 3),
        CONSTRAINT ck_plot_fork_status CHECK (
          status IN ('draft','running','ready','adopted','discarded')
        ),
        CONSTRAINT ck_plot_fork_ready_result CHECK (
          status <> 'ready' OR result_content IS NOT NULL
        )
      )
    `);
    // 同一步骤的分叉序号唯一：并发创建时由数据库兜底
    await queryRunner.query(`
      CREATE UNIQUE INDEX uq_plot_fork_step_index
        ON plot_derive_forks (parent_step_id, fork_index)
    `);
    await queryRunner.query(`
      CREATE INDEX idx_plot_fork_session
        ON plot_derive_forks (session_id, created_at)
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('DROP TABLE IF EXISTS plot_derive_forks');
  }
}
