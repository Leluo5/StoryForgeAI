import type { MigrationInterface, QueryRunner } from 'typeorm';

// RA-0 T06 前置缺陷修复：ai_agents 名称唯一约束收窄为 legacy 部分索引
//
// 背景：M3b 设计的 uq_ai_agents_author_name UNIQUE (author_id, name) 面向用户手建 Agent；
// 但 V2 系统 Agent（flow_step_agent / role_agent）按设计克隆流程步骤名，
// agent-provision.bindRoles 克隆同名 role_agent 必然撞 23505（被 save().catch 静默吞掉后
// 事务中止，下一条 INSERT 报 25P02），导致 role_agent 创建路径从未可用（技术方案偏差表第 14 行）。
//
// 修复：唯一约束仅约束 kind='legacy'（用户手建 Agent），系统 Agent 允许同名。
// V1 应用层同名校验（agent.service.ts createAgent/updateAgent 的 findOneBy + 409）保持不变。

export class AgentNameUniqueLegacyMigration1762300000000 implements MigrationInterface {
  name = 'AgentNameUniqueLegacyMigration1762300000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE ai_agents DROP CONSTRAINT IF EXISTS uq_ai_agents_author_name`);
    await queryRunner.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS uq_ai_agents_author_name_legacy
      ON ai_agents (author_id, name)
      WHERE kind = 'legacy'
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX IF EXISTS uq_ai_agents_author_name_legacy`);
    await queryRunner.query(`ALTER TABLE ai_agents ADD CONSTRAINT uq_ai_agents_author_name UNIQUE (author_id, name)`);
  }
}
