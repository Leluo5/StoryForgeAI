import type { MigrationInterface, QueryRunner } from 'typeorm';

// M3c-6 T01：章末钩子台账表
// 设计见 docs/01-产品与设计/章末钩子台账设计.md §3.1（权威口径 v1.0，评审通过）
// 表结构以设计稿 §3.1 为准，落地时同步契约（packages/contracts/src/chapter-hook.ts）。
//
// 【序号偏差说明】
//   设计稿 §3.1 原定 1762100000000，但该时间戳已被 KnowledgeTagV2Migration1762100000000
//   （apps/api/src/database/migrations/1762100000000-knowledge-tag-v2.ts）占用，
//   TypeORM 迁移以时间戳排序并要求唯一，故本迁移改用 1762800000000（接在最新
//   1762700000000-recommendation-events 之后），文件名 1762800000000-chapter-hooks.ts、
//   类名 ChapterHooks1762800000000。
//
// 【迁移步骤】
//   1. 建 chapter_hooks（§3.1 DDL：全部 FK + UNIQUE + CHECK，含 ck_chapter_hook_paid_payoff）
//   2. 建 3 个查询索引（chapter 联合 / work+status / payoff）
// 【down】先 drop 3 个索引，再 drop 表 CASCADE；不影响章节与正文（设计 §八）。
export class ChapterHooks1762800000000 implements MigrationInterface {
  name = 'ChapterHooks1762800000000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE chapter_hooks (
        id uuid PRIMARY KEY,
        work_id uuid NOT NULL,
        chapter_id uuid NOT NULL,
        slot smallint NOT NULL,
        hook_type varchar(16) NOT NULL,
        strength smallint NOT NULL,
        status varchar(16) NOT NULL DEFAULT 'planned',
        payoff_chapter_id uuid,
        note varchar(500) NOT NULL DEFAULT '',
        created_by uuid NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT fk_chapter_hook_chapter FOREIGN KEY (chapter_id)
          REFERENCES chapters(id) ON DELETE CASCADE,
        CONSTRAINT fk_chapter_hook_payoff FOREIGN KEY (payoff_chapter_id)
          REFERENCES chapters(id) ON DELETE SET NULL,
        CONSTRAINT uq_chapter_hook_slot UNIQUE (chapter_id, slot),
        CONSTRAINT ck_chapter_hook_slot CHECK (slot BETWEEN 1 AND 3),
        CONSTRAINT ck_chapter_hook_type CHECK (
          hook_type IN ('info_gap','crisis','emotion','twist','other')
        ),
        CONSTRAINT ck_chapter_hook_strength CHECK (strength BETWEEN 1 AND 3),
        CONSTRAINT ck_chapter_hook_status CHECK (
          status IN ('planned','planted','paid','dropped')
        ),
        CONSTRAINT ck_chapter_hook_paid_payoff CHECK (
          status <> 'paid' OR payoff_chapter_id IS NOT NULL
        )
      )
    `);
    await queryRunner.query(
      `CREATE INDEX idx_chapter_hooks_chapter
         ON chapter_hooks (chapter_id, slot)`
    );
    await queryRunner.query(
      `CREATE INDEX idx_chapter_hooks_work_status
         ON chapter_hooks (work_id, status)`
    );
    await queryRunner.query(
      `CREATE INDEX idx_chapter_hooks_payoff
         ON chapter_hooks (payoff_chapter_id)`
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('DROP INDEX IF EXISTS idx_chapter_hooks_payoff');
    await queryRunner.query('DROP INDEX IF EXISTS idx_chapter_hooks_work_status');
    await queryRunner.query('DROP INDEX IF EXISTS idx_chapter_hooks_chapter');
    await queryRunner.query('DROP TABLE IF EXISTS chapter_hooks CASCADE');
  }
}
