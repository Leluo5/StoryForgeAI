import type { MigrationInterface, QueryRunner } from 'typeorm';
import { KNOWLEDGE_AGENT_JOB_KINDS, KNOWLEDGE_JOB_KINDS, sqlStringList } from '../knowledge-enums';

// 接口契约 §5.7.2 库务 Job（步 2：创建）：knowledge_jobs 增 agent_id + kind CHECK 扩到 kb.*。
// 存储沿用 M3c-3 已决策的独立 knowledge_jobs（02 §2.7 决策 A），不新建 ai_tasks 行；
// `scope=knowledge` 语义由 kb.* kind 命名空间 + 本表承载。
// 单独一条迁移而不是改历史 DDL：已应用环境无法回放历史迁移。
// KNOWLEDGE_JOB_KINDS 已含 kb.*（历史迁移重建 CHECK 时同样包含），此处直接复用；
// down 回滚时剔除 kb.*，恢复步 2 之前的 kind 集合。
const ALL_JOB_KINDS = KNOWLEDGE_JOB_KINDS;
const LEGACY_JOB_KINDS = KNOWLEDGE_JOB_KINDS.filter(
  (kind) => !(KNOWLEDGE_AGENT_JOB_KINDS as readonly string[]).includes(kind)
);

export class KnowledgeAgentJob1762800002800 implements MigrationInterface {
  name = 'KnowledgeAgentJob1762800002800';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE knowledge_jobs DROP CONSTRAINT IF EXISTS knowledge_jobs_kind_check;
      ALTER TABLE knowledge_jobs ADD CONSTRAINT knowledge_jobs_kind_check
        CHECK (kind IN (${sqlStringList(ALL_JOB_KINDS)}))
    `);
    // 执行 Agent：作者删 Agent 时置空（与 ai_tools.agent_id 同口径）
    await queryRunner.query(
      'ALTER TABLE knowledge_jobs ADD COLUMN IF NOT EXISTS agent_id uuid REFERENCES ai_agents(id) ON DELETE SET NULL'
    );
    await queryRunner.query(
      'CREATE INDEX IF NOT EXISTS idx_knowledge_jobs_agent ON knowledge_jobs (agent_id)'
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    // 先清掉 kb.* 作业（事件表 ON DELETE CASCADE），否则无法恢复旧 CHECK
    await queryRunner.query(
      `DELETE FROM knowledge_jobs WHERE kind IN (${sqlStringList(KNOWLEDGE_AGENT_JOB_KINDS)})`
    );
    await queryRunner.query('DROP INDEX IF EXISTS idx_knowledge_jobs_agent');
    await queryRunner.query('ALTER TABLE knowledge_jobs DROP COLUMN IF EXISTS agent_id');
    await queryRunner.query(`
      ALTER TABLE knowledge_jobs DROP CONSTRAINT IF EXISTS knowledge_jobs_kind_check;
      ALTER TABLE knowledge_jobs ADD CONSTRAINT knowledge_jobs_kind_check
        CHECK (kind IN (${sqlStringList(LEGACY_JOB_KINDS)}))
    `);
  }
}
