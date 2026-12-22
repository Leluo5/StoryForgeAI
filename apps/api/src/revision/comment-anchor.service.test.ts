import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { CommentAnchor } from '@storyforge/contracts';
import { createWritingFixture, destroyWritingFixture, type WritingFixture } from '../../test/writing-fixture';
import { AuditService } from './audit.service';
import { CommentAnchorLifecycleService } from './comment-anchor.service';
import { StructureService } from '../writing/structure.service';

let fixture: WritingFixture;
let service: CommentAnchorLifecycleService;
let structure: StructureService;

function paragraph(text: string): Record<string, unknown> {
  return { type: 'paragraph', content: [{ type: 'text', text }] };
}
function doc(...texts: string[]): Record<string, unknown> {
  return { type: 'doc', content: texts.map(paragraph) };
}
function anchor(text: string, overrides: Partial<CommentAnchor> = {}): CommentAnchor {
  return {
    start: 0,
    end: Math.max(1, text.length),
    original_text: text,
    before_text: '',
    after_text: '',
    version: 0,
    ...overrides
  };
}

async function setDocument(chapterId: string, document: Record<string, unknown>, version: number): Promise<void> {
  await fixture.dataSource.query(
    'UPDATE chapters SET document = $2, version = $3 WHERE id = $1',
    [chapterId, JSON.stringify(document), version]
  );
}

async function insertComment(
  chapterId: string,
  value: CommentAnchor,
  overrides: { parentId?: string | null; content?: string; authorId?: string; anchorStatus?: string } = {}
): Promise<string> {
  const id = randomUUID();
  await fixture.dataSource.query(
    `INSERT INTO comment_threads (id, chapter_id, anchor, content, author_id, parent_id, status, anchor_status)
     VALUES ($1, $2, $3, $4, $5, $6, 'open', $7)`,
    [
      id,
      chapterId,
      JSON.stringify(value),
      overrides.content ?? '这段需要展开',
      overrides.authorId ?? fixture.authorId,
      overrides.parentId ?? null,
      overrides.anchorStatus ?? 'attached'
    ]
  );
  return id;
}

async function readComment(id: string): Promise<{
  anchor: CommentAnchor;
  content: string;
  author_id: string;
  anchor_status: string;
  anchor_orphaned_reason: string | null;
  anchor_orphaned_at: Date | null;
  updated_at: Date;
}> {
  const [row] = await fixture.dataSource.query(
    `SELECT anchor, content, author_id, anchor_status, anchor_orphaned_reason, anchor_orphaned_at, updated_at
       FROM comment_threads WHERE id = $1`,
    [id]
  );
  return row;
}

beforeEach(async () => {
  fixture = await createWritingFixture();
  service = new CommentAnchorLifecycleService(fixture.dataSource, new AuditService(fixture.dataSource));
  structure = new StructureService(fixture.dataSource);
});
afterEach(() => destroyWritingFixture(fixture));

describe('CommentAnchorLifecycleService (P1-12, real PostgreSQL)', () => {
  it('keeps the comment and migrates offsets when a paragraph is inserted before the quote', async () => {
    await setDocument(fixture.chapterId, doc('第一段', '第二段'), 0);
    const commentId = await insertComment(fixture.chapterId, anchor('第二段', { start: 6, end: 9 }));

    await setDocument(fixture.chapterId, doc('新增', '第一段', '第二段'), 1);
    const result = await service.reconcileChapter(fixture.authorId, fixture.workId, fixture.chapterId);

    expect(result).toMatchObject({ checked: 1, relocated: 1, orphaned: 0, restored: 0 });
    const row = await readComment(commentId);
    expect(row.anchor_status).toBe('attached');
    expect(row.anchor.start).toBe(10);
    expect(row.anchor.end).toBe(13);
    expect(row.anchor.version).toBe(1);
    expect(row.anchor_orphaned_reason).toBeNull();
    // 不物理删除，内容与作者保留
    expect(row.content).toBe('这段需要展开');
    expect(row.author_id).toBe(fixture.authorId);
  });

  it('marks the anchor orphaned with reason and time when the quoted text is deleted', async () => {
    await setDocument(fixture.chapterId, doc('第一段', '第二段'), 0);
    const commentId = await insertComment(fixture.chapterId, anchor('第二段', { start: 6, end: 9 }));

    await setDocument(fixture.chapterId, doc('第一段'), 1);
    const result = await service.reconcileChapter(fixture.authorId, fixture.workId, fixture.chapterId);

    expect(result).toMatchObject({ orphaned: 1 });
    const row = await readComment(commentId);
    expect(row.anchor_status).toBe('orphaned');
    expect(row.anchor_orphaned_reason).toBe('quote_missing');
    expect(row.anchor_orphaned_at).not.toBeNull();
    expect(row.content).toBe('这段需要展开');
    expect(row.author_id).toBe(fixture.authorId);
    // 原文引用保留在 anchor 中
    expect(row.anchor.original_text).toBe('第二段');
  });

  it('is idempotent: a repeated reconcile writes nothing and keeps reason/time stable', async () => {
    await setDocument(fixture.chapterId, doc('第一段', '第二段'), 0);
    const commentId = await insertComment(fixture.chapterId, anchor('第二段', { start: 6, end: 9 }));
    await setDocument(fixture.chapterId, doc('第一段'), 1);

    await service.reconcileChapter(fixture.authorId, fixture.workId, fixture.chapterId);
    const first = await readComment(commentId);
    const second = await service.reconcileChapter(fixture.authorId, fixture.workId, fixture.chapterId);
    const after = await readComment(commentId);

    expect(second).toMatchObject({ checked: 1, relocated: 0, orphaned: 0, restored: 0 });
    expect(after.anchor_status).toBe('orphaned');
    expect(after.anchor_orphaned_reason).toBe('quote_missing');
    expect(after.anchor_orphaned_at?.getTime()).toBe(first.anchor_orphaned_at?.getTime());
    expect(after.updated_at.getTime()).toBe(first.updated_at.getTime());
  });

  it('restores an orphaned anchor when the quoted text comes back', async () => {
    await setDocument(fixture.chapterId, doc('第一段'), 0);
    const commentId = await insertComment(fixture.chapterId, anchor('第二段', { start: 6, end: 9 }));
    await service.reconcileChapter(fixture.authorId, fixture.workId, fixture.chapterId);
    expect((await readComment(commentId)).anchor_status).toBe('orphaned');

    await setDocument(fixture.chapterId, doc('第一段', '第二段'), 2);
    const result = await service.reconcileChapter(fixture.authorId, fixture.workId, fixture.chapterId);

    expect(result).toMatchObject({ restored: 1 });
    const row = await readComment(commentId);
    expect(row.anchor_status).toBe('attached');
    expect(row.anchor_orphaned_reason).toBeNull();
    expect(row.anchor_orphaned_at).toBeNull();
    expect(row.anchor.start).toBe(6);
    expect(row.anchor.end).toBe(9);
    expect(row.anchor.version).toBe(2);
  });

  it('only reconciles the affected chapter', async () => {
    const other = await structure.createChapter(fixture.authorId, fixture.workId, fixture.volumeId, { title: '第二章' });
    await setDocument(fixture.chapterId, doc('第一段', '第二段'), 0);
    await setDocument(other.id, doc('第一段', '第二段'), 0);
    const target = await insertComment(fixture.chapterId, anchor('第二段', { start: 6, end: 9 }));
    const untouched = await insertComment(other.id, anchor('第二段', { start: 6, end: 9 }));

    await setDocument(fixture.chapterId, doc('新增', '第一段', '第二段'), 1);
    await service.reconcileChapter(fixture.authorId, fixture.workId, fixture.chapterId);

    expect((await readComment(target)).anchor.version).toBe(1);
    const otherRow = await readComment(untouched);
    expect(otherRow.anchor.start).toBe(6);
    expect(otherRow.anchor.version).toBe(0);
  });

  it('serializes concurrent reconciles without corrupting the anchor', async () => {
    await setDocument(fixture.chapterId, doc('第一段', '第二段'), 0);
    const commentId = await insertComment(fixture.chapterId, anchor('第二段', { start: 6, end: 9 }));
    await setDocument(fixture.chapterId, doc('新增', '第一段', '第二段'), 1);

    const [first, second] = await Promise.all([
      service.reconcileChapter(fixture.authorId, fixture.workId, fixture.chapterId),
      service.reconcileChapter(fixture.authorId, fixture.workId, fixture.chapterId)
    ]);

    expect(first.chapter_id).toBe(fixture.chapterId);
    expect(second.chapter_id).toBe(fixture.chapterId);
    const row = await readComment(commentId);
    expect(row.anchor_status).toBe('attached');
    expect(row.anchor.start).toBe(10);
    expect(row.anchor.end).toBe(13);
    expect(first.relocated + second.relocated).toBe(1);
  });

  it('propagates the parent status to replies', async () => {
    await setDocument(fixture.chapterId, doc('第一段', '第二段'), 0);
    const root = await insertComment(fixture.chapterId, anchor('第二段', { start: 6, end: 9 }));
    const reply = await insertComment(fixture.chapterId, anchor('第二段', { start: 0, end: 1 }), { parentId: root });

    await setDocument(fixture.chapterId, doc('第一段'), 1);
    await service.reconcileChapter(fixture.authorId, fixture.workId, fixture.chapterId);

    expect((await readComment(root)).anchor_status).toBe('orphaned');
    expect((await readComment(reply)).anchor_status).toBe('orphaned');
    expect((await readComment(reply)).anchor_orphaned_reason).toBe('quote_missing');
  });
});
