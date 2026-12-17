import type { MigrationInterface, QueryRunner } from 'typeorm';

// M-Ed-6 T02 正文知识引用持久化（设计 02 §3.1–§3.3）
// 只做 additive：
//   1) knowledge_work_refs 增加 origin（manual / citation，存量默认 manual，不回溯改写）；
//   2) 新建 knowledge_text_citations（正文引用）与 3 个索引。
// 设计要点：
//   - 不落 status 列，读取时按 detached_at / entry_id / 条目 deleted_at 派生；
//   - entry_id 删除 SET NULL，保留标题/类型快照，引用不随条目物理删除丢失；
//   - range_start/end 为段内相对偏移，NULL 表示整段引用；
//   - 唯一键 (entry_id, chapter_id, paragraph_pid) 保证同一段同一条幂等；
//   - 不存正文、不存 structured，excerpt ≤120 字由契约与服务层约束。
// down 会丢引用数据，仅开发环境使用；生产回滚优先关闭 editor.annotationLayer，不 down。
export class KnowledgeTextCitations1762800002400 implements MigrationInterface {
  name = 'KnowledgeTextCitations1762800002400';

  async up(queryRunner: QueryRunner): Promise<void> {
    // ---- 1) 作品库引用来源 ----
    await queryRunner.query(`
      ALTER TABLE knowledge_work_refs
        ADD COLUMN IF NOT EXISTS origin varchar(16) NOT NULL DEFAULT 'manual'
    `);
    // CHECK 约束不幂等：先删后加，保证 up/down/up 可重复执行
    await queryRunner.query('ALTER TABLE knowledge_work_refs DROP CONSTRAINT IF EXISTS chk_kwr_origin');
    await queryRunner.query(`
      ALTER TABLE knowledge_work_refs
        ADD CONSTRAINT chk_kwr_origin CHECK (origin IN ('manual', 'citation'))
    `);

    // ---- 2) 正文引用 ----
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS knowledge_text_citations (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        work_id uuid NOT NULL REFERENCES works(id) ON DELETE CASCADE,
        entry_id uuid NULL REFERENCES knowledge_entries(id) ON DELETE SET NULL,
        entry_title_snapshot varchar(200) NOT NULL DEFAULT '',
        entry_type_snapshot varchar(16) NOT NULL DEFAULT '',
        chapter_id uuid NOT NULL REFERENCES chapters(id) ON DELETE CASCADE,
        paragraph_pid varchar(36) NOT NULL,
        range_start integer NULL,
        range_end integer NULL,
        excerpt varchar(120) NOT NULL DEFAULT '',
        citation_type varchar(16) NOT NULL DEFAULT 'reference',
        detached_at timestamptz NULL,
        created_by uuid NOT NULL REFERENCES authors(id),
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT chk_ktc_type CHECK (citation_type IN ('reference', 'excerpt', 'inspiration')),
        CONSTRAINT uq_ktc UNIQUE (entry_id, chapter_id, paragraph_pid)
      )
    `);
    // 按章读取（聚合端点只查当前章）
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS idx_ktc_chapter
        ON knowledge_text_citations (chapter_id, paragraph_pid)
    `);
    // 按条目统计未解除引用（删除确认 citation_count）
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS idx_ktc_entry
        ON knowledge_text_citations (entry_id)
    `);
    // 按作品读引用状态（解除/清理）
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS idx_ktc_work
        ON knowledge_text_citations (work_id, detached_at)
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('DROP INDEX IF EXISTS idx_ktc_work');
    await queryRunner.query('DROP INDEX IF EXISTS idx_ktc_entry');
    await queryRunner.query('DROP INDEX IF EXISTS idx_ktc_chapter');
    await queryRunner.query('DROP TABLE IF EXISTS knowledge_text_citations CASCADE');
    await queryRunner.query('ALTER TABLE knowledge_work_refs DROP CONSTRAINT IF EXISTS chk_kwr_origin');
    await queryRunner.query('ALTER TABLE knowledge_work_refs DROP COLUMN IF EXISTS origin');
  }
}
