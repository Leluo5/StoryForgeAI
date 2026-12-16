import type { MigrationInterface, QueryRunner } from 'typeorm';

// W21 章节导航强化（章节导航强化设计 §二 §四 §六）
// 1) chapters 增加 stage / word_target / last_edited_at：导航健康度与元信息字段。
// 2) chapters 增加 search_text：树内正文检索的纯文本列（写入时维护，搜索时避免解析 JSONB）。
// 3) 补齐导航聚合所需索引：待办按章节、修订/评论按章节+状态。
// 存量章节：stage 默认 draft、word_target 默认 0、last_edited_at 回填当前时间；
// search_text 在 up 内按现有 document 回填一次。
const CHECK_STAGE = `
  DO $$
  BEGIN
    IF NOT EXISTS (
      SELECT 1 FROM pg_constraint WHERE conname = 'chapters_stage_check'
    ) THEN
      ALTER TABLE chapters
        ADD CONSTRAINT chapters_stage_check
        CHECK (stage IN ('draft', 'revising', 'pending_publish', 'published'));
    END IF;
  END $$;
`;

const CHECK_WORD_TARGET = `
  DO $$
  BEGIN
    IF NOT EXISTS (
      SELECT 1 FROM pg_constraint WHERE conname = 'chapters_word_target_check'
    ) THEN
      ALTER TABLE chapters
        ADD CONSTRAINT chapters_word_target_check
        CHECK (word_target >= 0);
    END IF;
  END $$;
`;

/** 递归抽取 ProseMirror 文本节点；段落之间以换行分隔，便于按段检索 */
function extractText(node: unknown): string {
  if (node == null || typeof node !== 'object') return '';
  const record = node as Record<string, unknown>;
  const own = typeof record.text === 'string' ? record.text : '';
  const children = Array.isArray(record.content) ? record.content : [];
  if (children.length === 0) return own;
  const type = typeof record.type === 'string' ? record.type : '';
  const separator = type === 'doc' || type === 'paragraph' || type === 'heading' ? '\n' : '';
  return own + children.map(extractText).join('') + separator;
}

export class ChapterNavigationMeta1762800001500 implements MigrationInterface {
  name = 'ChapterNavigationMeta1762800001500';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE chapters
        ADD COLUMN IF NOT EXISTS stage varchar(16) NOT NULL DEFAULT 'draft',
        ADD COLUMN IF NOT EXISTS word_target integer NOT NULL DEFAULT 0,
        ADD COLUMN IF NOT EXISTS last_edited_at timestamptz,
        ADD COLUMN IF NOT EXISTS search_text text NOT NULL DEFAULT ''
    `);
    await queryRunner.query(CHECK_STAGE);
    await queryRunner.query(CHECK_WORD_TARGET);
    await queryRunner.query(`
      UPDATE chapters SET last_edited_at = now() WHERE last_edited_at IS NULL
    `);
    // 回填 search_text（一次性；此后由章节创建/保存维护）
    const rows = (await queryRunner.query('SELECT id, document FROM chapters')) as Array<{
      id: string;
      document: unknown;
    }>;
    for (const row of rows) {
      const text = extractText(row.document).replace(/[ \t]+/g, ' ').trim();
      await queryRunner.query('UPDATE chapters SET search_text = $1 WHERE id = $2', [text, row.id]);
    }
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS idx_revision_sets_chapter_status
        ON revision_sets (chapter_id, status)
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS idx_comment_threads_chapter_status
        ON comment_threads (chapter_id, status)
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS idx_todos_chapter_status
        ON todos (chapter_id, status) WHERE chapter_id IS NOT NULL
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('DROP INDEX IF EXISTS idx_todos_chapter_status');
    await queryRunner.query('DROP INDEX IF EXISTS idx_comment_threads_chapter_status');
    await queryRunner.query('DROP INDEX IF EXISTS idx_revision_sets_chapter_status');
    await queryRunner.query(`
      ALTER TABLE chapters
        DROP CONSTRAINT IF EXISTS chapters_word_target_check,
        DROP CONSTRAINT IF EXISTS chapters_stage_check,
        DROP COLUMN IF EXISTS search_text,
        DROP COLUMN IF EXISTS last_edited_at,
        DROP COLUMN IF EXISTS word_target,
        DROP COLUMN IF EXISTS stage
    `);
  }
}
