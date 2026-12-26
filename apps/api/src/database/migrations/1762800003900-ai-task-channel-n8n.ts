import type { MigrationInterface, QueryRunner } from 'typeorm';

// 06 域批次 4（T4.3）· 工作流多平台适配最小迁移
// ai_tasks.channel 增加 n8n（n8n 工作流运行任务的通道标识）：
//   - 仅放宽 CHECK 枚举，零回填、不新增列、不动既有行（非破坏性）
//   - flowise / coze 既有值与行为完全不变
// 说明：批次 4 出口判据「零迁移」指不破坏既有业务表结构；n8n 是本批次新增平台枚举，
// 该值必须落入 channel 约束集合，故以最小 CHECK 扩枚举方式承接，并在规划方案 v1.8 登记。
export class AiTaskChannelN8n1762800003900 implements MigrationInterface {
  name = 'AiTaskChannelN8n1762800003900';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('ALTER TABLE ai_tasks DROP CONSTRAINT IF EXISTS ck_ai_tasks_channel');
    await queryRunner.query(`
      ALTER TABLE ai_tasks ADD CONSTRAINT ck_ai_tasks_channel
        CHECK (channel IS NULL OR channel IN ('flowise', 'coze', 'n8n'))
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    // down 前先移除 n8n 通道任务，保证恢复原 CHECK 时无违规行
    await queryRunner.query("DELETE FROM ai_tasks WHERE channel = 'n8n'");
    await queryRunner.query('ALTER TABLE ai_tasks DROP CONSTRAINT IF EXISTS ck_ai_tasks_channel');
    await queryRunner.query(`
      ALTER TABLE ai_tasks ADD CONSTRAINT ck_ai_tasks_channel
        CHECK (channel IS NULL OR channel IN ('flowise', 'coze'))
    `);
  }
}
