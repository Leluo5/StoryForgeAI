import type { MigrationInterface, QueryRunner } from 'typeorm';

// 接口契约 §5.7.6 配置挂载 · 步 4（K-Agent-3）：补注册 kb.link_suggest / kb.consistency_check。
// 步 2 已注册 kb.type_detect / kb.structure / kb.auto_tag（迁移 1762800002900）；
// 本步执行器接入后，两个 K-Agent-3 工具同时开放（仍可在 PATCH /api/v1/ai-tools/:toolId 关闭）。
// 服务端权威、幂等；不改已合入迁移。
export class KnowledgeAgentToolsP2_1762800003200 implements MigrationInterface {
  name = 'KnowledgeAgentToolsP2_1762800003200';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      INSERT INTO ai_tools (id, tool_id, name, description, enabled)
      VALUES
        (gen_random_uuid(), 'kb.link_suggest', '关联建议', '为知识条目生成跨条目关联建议（不自动建边，须 apply）', true),
        (gen_random_uuid(), 'kb.consistency_check', '一致性巡检', '对指定条目输出只读一致性报告（不修改条目）', true)
      ON CONFLICT (tool_id) DO NOTHING
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      "DELETE FROM ai_tools WHERE tool_id IN ('kb.link_suggest','kb.consistency_check')"
    );
  }
}
