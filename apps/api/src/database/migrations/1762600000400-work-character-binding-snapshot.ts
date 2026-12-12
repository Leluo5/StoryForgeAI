import type { MigrationInterface, QueryRunner } from 'typeorm';

// RA-3 T03：作品角色绑定表加回滚快照列
// 设计见 docs/02-技术与架构/角色强化设计-RA-3至RA-5.md §2.3、任务规划 T03
// previous_snapshot 保存上一版 (binding_mode, overrides)，切换/覆盖变更时写入，
// 回滚即写回并再记审计。独立列（非 overrides._previous 内嵌），避免污染覆盖 JSONB 白名单校验。
export class WorkCharacterBindingSnapshot1762600000400 implements MigrationInterface {
  name = 'WorkCharacterBindingSnapshot1762600000400';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      'ALTER TABLE work_character_bindings ADD COLUMN previous_snapshot jsonb'
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('ALTER TABLE work_character_bindings DROP COLUMN IF EXISTS previous_snapshot');
  }
}
