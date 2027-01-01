import type { MigrationInterface, QueryRunner } from 'typeorm';

// 07 协作与治理批次 5（T5.1）· 保存计数索引
// 运维指标 collab.saves_since_start / saves_24h（GET /ops/metrics，Prometheus 每 30s 抓取一次）按
// created_at 时间范围统计 chapter_changes 行数；该表此前只有主键与两条唯一约束，没有时间索引，
// 每次抓取都会全表扫描。本迁移补 idx_chapter_changes_created：chapter_changes(created_at)。
// 既有索引（chapter_changes_pkey / uq_chapter_change_id / uq_chapter_client_sequence）保留，不合并。
export class ChapterChangesCreatedIndex1762800004600 implements MigrationInterface {
  name = 'ChapterChangesCreatedIndex1762800004600';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS idx_chapter_changes_created
        ON chapter_changes(created_at ASC)
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('DROP INDEX IF EXISTS idx_chapter_changes_created');
  }
}
