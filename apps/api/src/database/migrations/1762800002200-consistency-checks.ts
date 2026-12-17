import type { MigrationInterface, QueryRunner } from 'typeorm';

// W25a F3 §2.10 一致性检查（剧情强化设计-2.8至2.13 §四）
// consistency_runs / consistency_findings：一次检查与命中明细，run 清理时级联删除 findings；
// consistency_ignore_stats：按作品的「忽略计数」，不随 run 清理（产品口径 9）。
export class ConsistencyChecks1762800002200 implements MigrationInterface {
  name = 'ConsistencyChecks1762800002200';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS consistency_runs (
        id uuid PRIMARY KEY,
        work_id uuid NOT NULL,
        scope varchar(16) NOT NULL DEFAULT 'work',
        rules jsonb NOT NULL DEFAULT '[]'::jsonb,
        rule_version varchar(16) NOT NULL,
        status varchar(16) NOT NULL DEFAULT 'running',
        summary jsonb NOT NULL DEFAULT '{}'::jsonb,
        created_by uuid NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now(),
        finished_at timestamptz,
        CONSTRAINT fk_consistency_run_work FOREIGN KEY (work_id)
          REFERENCES works(id) ON DELETE CASCADE,
        CONSTRAINT fk_consistency_run_author FOREIGN KEY (created_by)
          REFERENCES authors(id) ON DELETE CASCADE,
        CONSTRAINT ck_consistency_run_scope CHECK (scope IN ('work','chapter','node')),
        CONSTRAINT ck_consistency_run_status CHECK (status IN ('running','succeeded','failed'))
      )
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS idx_consistency_runs_work_created
        ON consistency_runs(work_id, created_at DESC)
    `);
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS consistency_findings (
        id uuid PRIMARY KEY,
        run_id uuid NOT NULL,
        work_id uuid NOT NULL,
        rule_code varchar(32) NOT NULL,
        severity varchar(4) NOT NULL,
        entity_type varchar(24) NOT NULL,
        entity_id uuid NOT NULL,
        chapter_id uuid,
        message varchar(500) NOT NULL,
        suggestion varchar(500) NOT NULL DEFAULT '',
        status varchar(16) NOT NULL DEFAULT 'open',
        fingerprint char(64) NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT fk_consistency_finding_run FOREIGN KEY (run_id)
          REFERENCES consistency_runs(id) ON DELETE CASCADE,
        CONSTRAINT fk_consistency_finding_work FOREIGN KEY (work_id)
          REFERENCES works(id) ON DELETE CASCADE,
        CONSTRAINT fk_consistency_finding_chapter FOREIGN KEY (chapter_id)
          REFERENCES chapters(id) ON DELETE SET NULL,
        CONSTRAINT ck_consistency_finding_severity CHECK (severity IN ('P0','P1','P2')),
        CONSTRAINT ck_consistency_finding_status CHECK (status IN ('open','ignored','fixed')),
        CONSTRAINT uq_consistency_finding_run_rule_fingerprint
          UNIQUE (run_id, rule_code, fingerprint)
      )
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS idx_consistency_findings_run
        ON consistency_findings(run_id)
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS idx_consistency_findings_work_rule
        ON consistency_findings(work_id, rule_code)
    `);
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS consistency_ignore_stats (
        work_id uuid NOT NULL,
        rule_code varchar(32) NOT NULL,
        fingerprint char(64) NOT NULL,
        ignore_count integer NOT NULL DEFAULT 0,
        last_ignored_at timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY (work_id, rule_code, fingerprint),
        CONSTRAINT fk_consistency_ignore_stat_work FOREIGN KEY (work_id)
          REFERENCES works(id) ON DELETE CASCADE,
        CONSTRAINT ck_consistency_ignore_stat_count CHECK (ignore_count >= 0)
      )
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('DROP TABLE IF EXISTS consistency_ignore_stats CASCADE');
    await queryRunner.query('DROP INDEX IF EXISTS idx_consistency_findings_work_rule');
    await queryRunner.query('DROP INDEX IF EXISTS idx_consistency_findings_run');
    await queryRunner.query('DROP TABLE IF EXISTS consistency_findings CASCADE');
    await queryRunner.query('DROP INDEX IF EXISTS idx_consistency_runs_work_created');
    await queryRunner.query('DROP TABLE IF EXISTS consistency_runs CASCADE');
  }
}
