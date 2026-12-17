import type { MigrationInterface, QueryRunner } from 'typeorm';

// W25b F6 §2.13 作品备份（剧情强化设计-2.8至2.13 §七）
// work_backups：备份任务/文件记录（不能只靠内存任务），file_key 不对外暴露，仅签名下载。
// 保留策略：每作品最近 3 份 / 30 天；expires_at 驱动清理。
export class WorkBackups1762800002000 implements MigrationInterface {
  name = 'WorkBackups1762800002000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS work_backups (
        id uuid PRIMARY KEY,
        work_id uuid NOT NULL,
        status varchar(16) NOT NULL DEFAULT 'queued',
        schema_version varchar(16) NOT NULL,
        file_key text,
        size_bytes bigint NOT NULL DEFAULT 0,
        checksum char(64) NOT NULL DEFAULT '',
        counts jsonb NOT NULL DEFAULT '{}'::jsonb,
        error jsonb,
        created_by uuid NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now(),
        expires_at timestamptz NOT NULL,
        CONSTRAINT fk_work_backup_work FOREIGN KEY (work_id)
          REFERENCES works(id) ON DELETE CASCADE,
        CONSTRAINT fk_work_backup_author FOREIGN KEY (created_by)
          REFERENCES authors(id) ON DELETE CASCADE,
        CONSTRAINT ck_work_backup_status
          CHECK (status IN ('queued', 'running', 'succeeded', 'failed')),
        CONSTRAINT ck_work_backup_size CHECK (size_bytes >= 0)
      )
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS idx_work_backups_work_created
        ON work_backups(work_id, created_at DESC)
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX IF EXISTS idx_work_backups_work_created`);
    await queryRunner.query(`DROP TABLE IF EXISTS work_backups`);
  }
}
