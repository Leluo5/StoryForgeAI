import type { MigrationInterface, QueryRunner } from 'typeorm';

// 接口契约 §5.7.6 配置挂载 · 步 2：注册 3 个知识库工具（kb.type_detect / kb.structure / kb.auto_tag）。
// kb.link_suggest / kb.consistency_check 按实施计划留步 4（K-Agent-3），本步不预置，
// 请求对应 kind 时按「工具不存在」返回 409 TOOL_DISABLED。
// 服务端权威、幂等；工具可被作者绑定执行 Agent（ai_tools.agent_id）。
export class KnowledgeAgentTools1762800002900 implements MigrationInterface {
  name = 'KnowledgeAgentTools1762800002900';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      INSERT INTO ai_tools (id, tool_id, name, description, enabled)
      VALUES
        (gen_random_uuid(), 'kb.type_detect', '类型判定', '入库前判定知识条目类型', true),
        (gen_random_uuid(), 'kb.structure', '结构化拆分', '将知识条目原文拆分为结构化字段', true),
        (gen_random_uuid(), 'kb.auto_tag', '自动打标', '为知识条目生成标签建议（默认只建议不写库）', true)
      ON CONFLICT (tool_id) DO NOTHING
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      "DELETE FROM ai_tools WHERE tool_id IN ('kb.type_detect','kb.structure','kb.auto_tag')"
    );
  }
}
