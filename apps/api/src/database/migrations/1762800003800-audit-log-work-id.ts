import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * 07 治理域批次 1 T1.2（D-5=B）：审计 `work_id` 列化。
 *
 * 背景：审计此前只在 `detail->>'work_id'` 里带作品归属，作品内查询按 jsonb 表达式过滤，
 * 既无法加普通索引（F-05），也无法后续收紧归属约束。本迁移新增 `work_id uuid NULL` 列，
 * 把存量 jsonb 值回填进列，并建立 `(work_id, created_at DESC)` 索引供作品内倒序分页命中。
 *
 * 回填策略：
 * - 存量行按 `detail->>'work_id'` 回填，只接受标准 UUID 文本，非法/缺失一律保持 NULL；
 * - 列允许 NULL：账号级等无作品归属的审计没有 work_id，且旧实例在新旧版本切换窗口内写入的行
 *   也可能暂时为 NULL；新代码双写（列 + detail 保留）后不再产生新的 NULL 作品行；
 * - 回填写在迁移内，`WHERE work_id IS NULL` 保证可重跑；切换窗口若仍有旧实例写入，
 *   可重复执行同一 UPDATE（见 `docs/07-上线与运维/数据库迁移记录.md` §4.21）补登。
 *
 * 数据影响：仅新增 1 列 + 1 索引，`detail` 原样保留；`down` 只删列与索引，不丢审计行与 detail。
 */
export class AuditLogWorkId1762800003800 implements MigrationInterface {
  name = 'AuditLogWorkId1762800003800';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('ALTER TABLE audit_logs ADD COLUMN IF NOT EXISTS work_id uuid');
    // 存量回填：只解析标准 UUID，避免脏 jsonb 值让类型转换报错中断迁移
    await queryRunner.query(`
      UPDATE audit_logs
         SET work_id = (detail->>'work_id')::uuid
       WHERE work_id IS NULL
         AND detail ? 'work_id'
         AND detail->>'work_id' ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'
    `);
    await queryRunner.query(
      'CREATE INDEX IF NOT EXISTS idx_audit_logs_work_created ON audit_logs (work_id, created_at DESC)'
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('DROP INDEX IF EXISTS idx_audit_logs_work_created');
    await queryRunner.query('ALTER TABLE audit_logs DROP COLUMN IF EXISTS work_id');
  }
}
