import type { MigrationInterface, QueryRunner } from 'typeorm';

// 06 域批次 5（T5.1）· AI 任务 usage 记账三列
// ai_tasks 增加 prompt_tokens / completion_tokens / model：
//   - 默认 0 / 0 / ''（对旧数据零回填，既有行按「无记账」呈现）
//   - 由 processor 在 succeeded 时写入（succeeded 事件 payload 同时落账）
// down 直接删列（历史记账不保留，符合「成本护栏」批次的可回滚口径）
export class AiTaskUsage1762800004000 implements MigrationInterface {
  name = 'AiTaskUsage1762800004000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('ALTER TABLE ai_tasks ADD COLUMN prompt_tokens integer NOT NULL DEFAULT 0');
    await queryRunner.query('ALTER TABLE ai_tasks ADD COLUMN completion_tokens integer NOT NULL DEFAULT 0');
    await queryRunner.query("ALTER TABLE ai_tasks ADD COLUMN model varchar(120) NOT NULL DEFAULT ''");
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('ALTER TABLE ai_tasks DROP COLUMN IF EXISTS model');
    await queryRunner.query('ALTER TABLE ai_tasks DROP COLUMN IF EXISTS completion_tokens');
    await queryRunner.query('ALTER TABLE ai_tasks DROP COLUMN IF EXISTS prompt_tokens');
  }
}