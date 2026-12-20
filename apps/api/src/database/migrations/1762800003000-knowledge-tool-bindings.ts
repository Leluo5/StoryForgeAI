import type { MigrationInterface, QueryRunner } from 'typeorm';

// 接口契约 §5.7.6 配置挂载（步 3）：知识库工具的作者级执行 Agent 绑定表。
// ai_tools 是跨作者共享的全局注册表，其 agent_id 只能存一个全局值，无法按作者隔离；
// 本表以 (author_id, tool_id) 唯一承载作者级绑定：
// - agent_id 非空 = 作者为该 kb.* 工具选择的执行 Agent；
// - agent_id 为空 = 作者显式解绑，解析时遮蔽 ai_tools.agent_id 的 legacy 全局兜底。
// 已应用环境无法回放历史迁移，故单独一条，不改 1760200000000 的 ai_tools DDL。
export class KnowledgeToolBindings1762800003000 implements MigrationInterface {
  name = 'KnowledgeToolBindings1762800003000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE knowledge_tool_bindings (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        author_id uuid NOT NULL REFERENCES authors(id) ON DELETE CASCADE,
        tool_id varchar(40) NOT NULL REFERENCES ai_tools(tool_id) ON DELETE CASCADE,
        agent_id uuid REFERENCES ai_agents(id) ON DELETE SET NULL,
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT uq_knowledge_tool_bindings_author_tool UNIQUE (author_id, tool_id)
      )
    `);
    await queryRunner.query(
      'CREATE INDEX idx_knowledge_tool_bindings_agent ON knowledge_tool_bindings (agent_id)'
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('DROP TABLE IF EXISTS knowledge_tool_bindings');
  }
}
