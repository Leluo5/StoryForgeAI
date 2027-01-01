import type { MigrationInterface, QueryRunner } from 'typeorm';

// 07 协作与治理批次 4（T4.2）· 协作保留期清理索引
// 为保留期清理（cleanup:collab，D-7=A）按时间 / 按章分批删除提供访问路径：
//   - idx_audit_logs_created：audit_logs(created_at)（审计 365 天）
//   - idx_notifications_read_created：notifications(read_at, created_at)（未读 90 天 / 已读 30 天）
//   - idx_version_snapshots_chapter_type_version：
//       version_snapshots(chapter_id, change_type, version_no DESC)（每章保留最近 50 个 + 手动与回滚快照的窗口裁剪）
// 既有索引（idx_audit_logs_actor / idx_audit_logs_work_created / idx_notifications_recipient /
// idx_version_snapshots_chapter / uq_version_snapshot_chapter_version）保留，不合并。
export class CollabRetentionIndexes1762800004500 implements MigrationInterface {
  name = 'CollabRetentionIndexes1762800004500';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS idx_audit_logs_created
        ON audit_logs(created_at ASC)
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS idx_notifications_read_created
        ON notifications(read_at ASC, created_at ASC)
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS idx_version_snapshots_chapter_type_version
        ON version_snapshots(chapter_id ASC, change_type ASC, version_no DESC)
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('DROP INDEX IF EXISTS idx_version_snapshots_chapter_type_version');
    await queryRunner.query('DROP INDEX IF EXISTS idx_notifications_read_created');
    await queryRunner.query('DROP INDEX IF EXISTS idx_audit_logs_created');
  }
}
