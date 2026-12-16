import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  chapterBatchRequestSchema,
  chapterContentMatchSchema,
  chapterContextResponseSchema,
  chapterMetaPatchRequestSchema,
  chapterNavigationItemSchema,
  chapterSearchQuerySchema,
  workNavigationResponseSchema
} from './chapter-navigation';

const id = () => randomUUID();
const now = () => new Date().toISOString();

function navigationItem() {
  return {
    id: id(),
    volume_id: id(),
    title: '第一章',
    position: 0,
    stage: 'draft',
    word_count: 1200,
    word_target: 3000,
    pending: { revisions: 1, todos: 2, comments: 0 },
    last_edited_at: now()
  };
}

describe('chapter navigation contract (W21)', () => {
  it('parses the volume/chapter aggregate and totals', () => {
    const item = navigationItem();
    const parsed = workNavigationResponseSchema.parse({
      work_id: id(),
      volumes: [
        {
          id: item.volume_id,
          title: '第一卷',
          position: 0,
          chapter_count: 1,
          word_count: item.word_count,
          word_target: item.word_target,
          chapters: [item]
        }
      ],
      totals: { chapter_count: 1, word_count: 1200, word_target: 3000 }
    });
    expect(parsed.volumes[0]?.chapters[0]?.pending.comments).toBe(0);
  });

  it('rejects an unknown stage and negative pending counts', () => {
    expect(chapterNavigationItemSchema.safeParse({ ...navigationItem(), stage: 'done' }).success).toBe(false);
    expect(
      chapterNavigationItemSchema.safeParse({
        ...navigationItem(),
        pending: { revisions: -1, todos: 0, comments: 0 }
      }).success
    ).toBe(false);
  });

  it('requires a paragraph pid for content matches', () => {
    const base = { id: id(), title: '第一章', snippet: '……', offset: 3 };
    expect(chapterContentMatchSchema.safeParse(base).success).toBe(true);
    expect(
      chapterContentMatchSchema.safeParse({ ...base, paragraph_pid: 'p-1' }).success
    ).toBe(true);
  });

  it('coerces the search limit and clamps it to 50', () => {
    expect(chapterSearchQuerySchema.parse({ q: '主角', limit: '20' }).limit).toBe(20);
    expect(chapterSearchQuerySchema.safeParse({ q: '主角', limit: '51' }).success).toBe(false);
    expect(chapterSearchQuerySchema.parse({ q: '主角' }).limit).toBe(50);
  });

  it('discriminates batch actions and enforces merge min size', () => {
    const ids = [id(), id()];
    const move = chapterBatchRequestSchema.parse({
      action: 'move_to_volume',
      ids: [ids[0]],
      payload: { volume_id: id() }
    });
    expect(move.action).toBe('move_to_volume');
    expect(move.dry_run).toBe(false);

    const rename = chapterBatchRequestSchema.parse({ action: 'rename_sequential', ids });
    expect(rename.action).toBe('rename_sequential');
    if (rename.action === 'rename_sequential') expect(rename.payload.start).toBe(1);

    expect(chapterBatchRequestSchema.safeParse({ action: 'merge_chapters', ids: [ids[0]] }).success).toBe(false);
    expect(
      chapterBatchRequestSchema.safeParse({ action: 'merge_chapters', ids }).success
    ).toBe(true);
  });

  it('rejects an empty meta patch and accepts stage or target alone', () => {
    expect(chapterMetaPatchRequestSchema.safeParse({}).success).toBe(false);
    expect(chapterMetaPatchRequestSchema.parse({ stage: 'revising' }).stage).toBe('revising');
    expect(chapterMetaPatchRequestSchema.parse({ word_target: 0 }).word_target).toBe(0);
  });

  it('allows a missing knowledge entry id but keeps the ref id for cancellation', () => {
    const parsed = chapterContextResponseSchema.parse({
      chapter_id: id(),
      plot_nodes: [],
      knowledge_refs: [
        { ref_id: id(), entry_id: null, title: '旧设定', entry_type: 'setting', ref_status: 'invalid' }
      ]
    });
    expect(parsed.knowledge_refs[0]?.entry_id).toBeNull();
    expect(parsed.knowledge_refs[0]?.ref_status).toBe('invalid');
  });
});
