import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  WORK_IMPORT_MAX_CHAPTERS_PER_VOLUME,
  WORK_IMPORT_MAX_TOTAL_CHARS,
  WORK_IMPORT_MAX_VOLUMES,
  workImportRequestSchema,
  workImportResponseSchema
} from './workbench-import';

const chapter = (title = '第一章', markdown = '# 开场\n正文。') => ({ title, markdown });

describe('workbench markdown import contract (W19)', () => {
  it('defaults dry_run to false and accepts a volume/chapter tree', () => {
    const parsed = workImportRequestSchema.parse({
      volumes: [{ title: '第一卷', chapters: [chapter(), chapter('第二章')] }]
    });
    expect(parsed.dry_run).toBe(false);
    expect(parsed.volumes[0]?.chapters).toHaveLength(2);
  });

  it('rejects empty volumes, empty chapters and oversized titles', () => {
    expect(workImportRequestSchema.safeParse({ volumes: [] }).success).toBe(false);
    expect(workImportRequestSchema.safeParse({ volumes: [{ title: '第一卷', chapters: [] }] }).success).toBe(false);
    expect(workImportRequestSchema.safeParse({ volumes: [{ title: '', chapters: [chapter()] }] }).success).toBe(false);
    expect(
      workImportRequestSchema.safeParse({ volumes: [{ title: '第一卷', chapters: [chapter('x'.repeat(201))] }] }).success
    ).toBe(false);
  });

  it('enforces volume, chapter and total size caps', () => {
    const tooManyVolumes = Array.from({ length: WORK_IMPORT_MAX_VOLUMES + 1 }, (_, index) => ({
      title: `第${index}卷`,
      chapters: [chapter()]
    }));
    expect(workImportRequestSchema.safeParse({ volumes: tooManyVolumes }).success).toBe(false);

    const tooManyChapters = Array.from({ length: WORK_IMPORT_MAX_CHAPTERS_PER_VOLUME + 1 }, (_, index) => chapter(`第${index}章`));
    expect(
      workImportRequestSchema.safeParse({ volumes: [{ title: '第一卷', chapters: tooManyChapters }] }).success
    ).toBe(false);

    expect(
      workImportRequestSchema.safeParse({
        volumes: [{ title: '第一卷', chapters: [chapter('第一章', 'x'.repeat(WORK_IMPORT_MAX_TOTAL_CHARS + 1))] }]
      }).success
    ).toBe(false);
  });

  it('parses the import response with preview and created ids', () => {
    const volumeId = randomUUID();
    const chapterId = randomUUID();
    const parsed = workImportResponseSchema.parse({
      dry_run: true,
      preview: {
        volume_count: 1,
        chapter_count: 1,
        characters: 12,
        volumes: [{ title: '第一卷', chapters: [{ title: '第一章', characters: 12 }] }]
      },
      created_volume_ids: [],
      created_chapter_ids: [],
      created_chapters: [
        {
          id: chapterId,
          work_id: randomUUID(),
          volume_id: volumeId,
          title: '第一章',
          position: 0,
          version: 0,
          content_hash: 'a'.repeat(64),
          word_count: 12
        }
      ]
    });
    expect(parsed.preview.chapter_count).toBe(1);
    expect(parsed.created_chapters[0]?.volume_id).toBe(volumeId);
  });

  it('A-5：引用数字段缺省为 0 / 空数组，旧响应仍可解析', () => {
    const legacy = workImportResponseSchema.parse({
      dry_run: true,
      preview: { volume_count: 0, chapter_count: 0, characters: 0, volumes: [] },
      created_volume_ids: [],
      created_chapter_ids: [],
      created_chapters: []
    });
    expect(legacy.preview.citation_count).toBe(0);
    expect(legacy.citation_count).toBe(0);
    expect(legacy.unresolved_citations).toEqual([]);
    const filled = workImportResponseSchema.parse({
      ...legacy,
      preview: { ...legacy.preview, citation_count: 2 },
      citation_count: 2,
      unresolved_citations: ['没有这条']
    });
    expect(filled.citation_count).toBe(2);
    expect(filled.unresolved_citations).toEqual(['没有这条']);
  });
});
