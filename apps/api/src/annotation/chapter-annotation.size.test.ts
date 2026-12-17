// M-Ed-6 T10 聚合响应体积门禁（G5 / D19，设计 02 §八）
// 口径：
//   - 单条批注读模型 ≤1KB：按 JSON 字符数（`JSON.stringify(item).length`）计量，
//     与契约「quote/before/after 各 ≤120 字、来源标题 ≤200 字」同口径；
//   - 单章 500 条响应 ≤1MB：按 UTF-8 字节计量（`Buffer.byteLength`），最坏中文约 730KB，留余量；
//   - 500 < CHAPTER_ANNOTATIONS_MAX(1000)，不应触发 truncated。
// 数据：250 条评论（quote/before/after/来源标签各 120 中文）+ 250 条知识引用（标题 200 中文 + 摘录 120 中文）。
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createWritingFixture, destroyWritingFixture, type WritingFixture } from '../../test/writing-fixture';
import { ChapterAnnotationService } from './chapter-annotation.service';
import { CharacterAnnotationAdapter } from './character-annotation.adapter';
import { CommentAnnotationAdapter } from './comment-annotation.adapter';
import { KnowledgeCitationAdapter } from './knowledge-citation.adapter';
import { PlotAnchorAdapter } from './plot-anchor.adapter';

const COMMENT_COUNT = 250;
const CITATION_COUNT = 250;
const ITEM_MAX_CHARS = 1024;
const RESPONSE_MAX_BYTES = 1024 * 1024;
const CJK_120 = '摘'.repeat(120);
const CJK_200 = '标'.repeat(200);

describe('本章批注聚合响应体积门禁', () => {
  let fixture: WritingFixture;
  let service: ChapterAnnotationService;

  beforeAll(async () => {
    fixture = await createWritingFixture();
    service = new ChapterAnnotationService(
      fixture.dataSource,
      new CommentAnnotationAdapter(fixture.dataSource),
      new CharacterAnnotationAdapter(fixture.dataSource),
      new KnowledgeCitationAdapter(fixture.dataSource),
      new PlotAnchorAdapter()
    );

    // 250 条评论：锚点三段 + 来源标签均取上限 120 字
    await fixture.dataSource.query(
      `INSERT INTO comment_threads (id, chapter_id, anchor, content, author_id, status, anchor_status)
       SELECT gen_random_uuid(), $1::uuid,
              jsonb_build_object(
                'start', i, 'end', i + 120,
                'original_text', $2::text, 'before_text', $3::text, 'after_text', $4::text,
                'version', 0
              ),
              $5::text, $6::uuid, 'open', 'attached'
       FROM generate_series(1, ${COMMENT_COUNT}) AS i`,
      [fixture.chapterId, CJK_120, CJK_120, CJK_120, CJK_120, fixture.authorId]
    );

    // 250 条知识引用：标题取 200 字上限、摘录取 120 字上限
    const entryId = randomUUID();
    await fixture.dataSource.query(
      `INSERT INTO knowledge_entries
         (id, owner_id, library_scope, entry_type, type_source, title, title_key,
          original_text, content_hash, search_text, structure_status)
       VALUES ($1::uuid, $2::uuid, 'global', 'character', 'manual', $3::text, $3::text,
               $3::text, $4::text, $3::text, 'ready')`,
      [entryId, fixture.authorId, CJK_200, randomUUID().replace(/-/g, '').padEnd(64, '0').slice(0, 64)]
    );
    await fixture.dataSource.query(
      `INSERT INTO knowledge_text_citations
         (id, work_id, entry_id, entry_title_snapshot, entry_type_snapshot, chapter_id,
          paragraph_pid, range_start, range_end, excerpt, citation_type, created_by)
       SELECT gen_random_uuid(), $1::uuid, $2::uuid, $3::text, 'character', $4::uuid,
              gen_random_uuid(), 0, 120, $5::text, 'reference', $6::uuid
       FROM generate_series(1, ${CITATION_COUNT})`,
      [fixture.workId, entryId, CJK_200, fixture.chapterId, CJK_120, fixture.authorId]
    );
  }, 300_000);

  afterAll(async () => {
    await destroyWritingFixture(fixture);
  });

  it('500 条：单条 ≤1KB、总响应 ≤1MB、未触发截断', async () => {
    const result = await service.annotations(fixture.authorId, fixture.workId, fixture.chapterId, {
      includeResolved: false
    });

    expect(result.annotations).toHaveLength(COMMENT_COUNT + CITATION_COUNT);
    expect(result.truncated).toBe(false);
    expect(result.partial).toBe(false);

    const sizes = result.annotations.map((annotation) => JSON.stringify(annotation).length);
    expect(Math.max(...sizes)).toBeLessThanOrEqual(ITEM_MAX_CHARS);

    const bytes = Buffer.byteLength(JSON.stringify(result.annotations));
    expect(bytes).toBeLessThanOrEqual(RESPONSE_MAX_BYTES);
  });
});
