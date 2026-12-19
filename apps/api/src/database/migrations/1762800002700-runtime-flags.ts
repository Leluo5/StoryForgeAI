import type { MigrationInterface, QueryRunner } from 'typeorm';

// 运行态开关治理（技术方案 v1.0 §3.1，2026-12-20 拍板）：
//   1) runtime_flags：覆盖值台账，一行 = 一个作用域上的一次生效声明；
//   2) runtime_flag_audits：不可变审计（只插入，吊销走 revoked_at，历史行保留）。
// 不触碰任何既有表，因此 down = DROP 两表，回滚无数据风险（新表空即等价于未启用）。
//
// 与方案正文的两处实现细化（已在文档「第一阶段实施记录」同步）：
//   a) 唯一索引用 NULLS NOT DISTINCT：scope_id 在 global 行为 NULL，默认 NULL 互不相等，
//      否则同一 flag_key 可以插入多行 global（PG 15+ 支持，运行基线 16/17 均满足）。
//   b) 追加两条查询索引：active 行按 scope 取快照；审计按 flag_key + created_at 分页。
export class RuntimeFlags1762800002700 implements MigrationInterface {
  name = 'RuntimeFlags1762800002700';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS runtime_flags (
        id uuid PRIMARY KEY,
        flag_key text NOT NULL,
        scope_type text NOT NULL,
        scope_id uuid NULL,
        enabled boolean NOT NULL,
        percent integer NULL,
        reason text NOT NULL,
        created_by uuid NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now(),
        expires_at timestamptz NULL,
        revoked_at timestamptz NULL,
        CONSTRAINT ck_runtime_flags_scope_type CHECK (scope_type IN ('global', 'author', 'work')),
        CONSTRAINT ck_runtime_flags_percent CHECK (percent IS NULL OR (percent BETWEEN 0 AND 100)),
        CONSTRAINT ck_runtime_flags_reason CHECK (char_length(reason) >= 4),
        CONSTRAINT ck_runtime_flags_scope CHECK (
          (scope_type = 'global' AND scope_id IS NULL)
          OR (scope_type <> 'global' AND scope_id IS NOT NULL)
        ),
        CONSTRAINT ck_runtime_flags_percent_scope CHECK (percent IS NULL OR scope_type = 'author')
      )
    `);
    await queryRunner.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS uq_runtime_flags_active
        ON runtime_flags (flag_key, scope_type, scope_id) NULLS NOT DISTINCT
        WHERE revoked_at IS NULL
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS idx_runtime_flags_active_scope
        ON runtime_flags (scope_type)
        WHERE revoked_at IS NULL
    `);
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS runtime_flag_audits (
        id uuid PRIMARY KEY,
        flag_key text NOT NULL,
        action text NOT NULL,
        scope_type text NULL,
        scope_id uuid NULL,
        enabled boolean NULL,
        percent integer NULL,
        reason text NULL,
        actor_id uuid NULL,
        actor_role text NULL,
        source text NOT NULL DEFAULT 'api',
        created_at timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT ck_runtime_flag_audits_action CHECK (action IN ('create', 'revoke', 'force_env', 'reload')),
        CONSTRAINT ck_runtime_flag_audits_scope_type CHECK (
          scope_type IS NULL OR scope_type IN ('global', 'author', 'work')
        ),
        CONSTRAINT ck_runtime_flag_audits_source CHECK (source IN ('api', 'cli', 'test'))
      )
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS idx_runtime_flag_audits_flag_created
        ON runtime_flag_audits (flag_key, created_at DESC)
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS idx_runtime_flag_audits_created
        ON runtime_flag_audits (created_at DESC)
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('DROP INDEX IF EXISTS idx_runtime_flag_audits_created');
    await queryRunner.query('DROP INDEX IF EXISTS idx_runtime_flag_audits_flag_created');
    await queryRunner.query('DROP TABLE IF EXISTS runtime_flag_audits');
    await queryRunner.query('DROP INDEX IF EXISTS idx_runtime_flags_active_scope');
    await queryRunner.query('DROP INDEX IF EXISTS uq_runtime_flags_active');
    await queryRunner.query('DROP TABLE IF EXISTS runtime_flags');
  }
}
