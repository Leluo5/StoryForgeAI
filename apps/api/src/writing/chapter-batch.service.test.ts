import { randomUUID } from 'node:crypto';
import { beforeEach, afterEach, describe, expect, it } from 'vitest';
import type { ProseMirrorNode } from '@storyforge/contracts';
import { createWritingFixture, destroyWritingFixture, type WritingFixture } from '../../test/writing-fixture';
import { ChapterBatchService } from './chapter-batch.service';
import { StructureService } from './structure.service';
import { ChapterEntity } from '../database/chapter.entity';

let fixture: WritingFixture;
let batch: ChapterBatchService;
let structure: StructureService;

function paragraph(pid: string, text: string): ProseMirrorNode {
  return { type: 'paragraph', attrs: { pid }, content: [{ type: 'text', text }] };
}
function doc(...paragraphs: ProseMirrorNode[]): ProseMirrorNode {
  return { type: 'doc', content: paragraphs };
}

async function setDocument(chapterId: string, document: ProseMirrorNode): Promise<void> {
  await fixture.dataSource.getRepository(ChapterEntity).update({ id: chapterId }, { document: document as never });
}

async function chaptersOf(volumeId: string): Promise<Array<{ id: string; position: number; title: string }>> {
  return fixture.dataSource.getRepository(ChapterEntity).find({
    where: { volume_id: volumeId, work_id: fixture.workId },
    order: { position: 'ASC' }
  });
}

beforeEach(async () => {
  fixture = await createWritingFixture();
  batch = new ChapterBatchService(fixture.dataSource);
  structure = new StructureService(fixture.dataSource);
});
afterEach(() => destroyWritingFixture(fixture));

describe('ChapterBatchService (W21, real PostgreSQL)', () => {
  it('moves chapters into another volume before an anchor and compacts both volumes', async () => {
    const volume2 = await structure.createVolume(fixture.authorId, fixture.workId, { title: '第二卷' });
    const existing = await structure.createChapter(fixture.authorId, fixture.workId, volume2.id, { title: '原第二章' });
    const second = await structure.createChapter(fixture.authorId, fixture.workId, fixture.volumeId, { title: '待移动' });

    const result = await batch.execute(fixture.authorId, fixture.workId, {
      action: 'move_to_volume',
      ids: [second.id],
      dry_run: false,
      payload: { volume_id: volume2.id, before_chapter_id: existing.id }
    });
    expect(result.updated.map((chapter) => chapter.id)).toEqual([second.id]);
    const moved = await chaptersOf(volume2.id);
    expect(moved.map((chapter) => chapter.id)).toEqual([second.id, existing.id]);
    expect(moved.map((chapter) => chapter.position)).toEqual([0, 1]);
    const source = await chaptersOf(fixture.volumeId);
    expect(source.map((chapter) => chapter.position)).toEqual([0]);
  });

  it('renames in chapter order, previews five and supports dry-run', async () => {
    await structure.createChapter(fixture.authorId, fixture.workId, fixture.volumeId, { title: '第二章' });
    const dry = await batch.execute(fixture.authorId, fixture.workId, {
      action: 'rename_sequential',
      ids: [fixture.chapterId, (await chaptersOf(fixture.volumeId))[1]!.id],
      dry_run: true,
      payload: { start: 1 }
    });
    expect(dry.preview).toHaveLength(2);
    expect(dry.updated).toEqual([]);
    expect((await chaptersOf(fixture.volumeId))[0]?.title).not.toBe('第 1 章');

    const applied = await batch.execute(fixture.authorId, fixture.workId, {
      action: 'rename_sequential',
      ids: [fixture.chapterId, (await chaptersOf(fixture.volumeId))[1]!.id],
      dry_run: false,
      payload: { start: 1 }
    });
    expect(applied.updated.map((chapter) => chapter.title)).toEqual(['第 1 章', '第 2 章']);
  });

  it('splits selected chapters into a new volume after the source volume', async () => {
    const second = await structure.createChapter(fixture.authorId, fixture.workId, fixture.volumeId, { title: '第二章' });
    const third = await structure.createChapter(fixture.authorId, fixture.workId, fixture.volumeId, { title: '第三章' });
    const result = await batch.execute(fixture.authorId, fixture.workId, {
      action: 'split_volume',
      ids: [second.id, third.id],
      dry_run: false,
      payload: { title: '新卷' }
    });
    expect(result.volume?.title).toBe('新卷');
    const source = await chaptersOf(fixture.volumeId);
    expect(source.map((chapter) => chapter.id)).toEqual([fixture.chapterId]);
    const split = await chaptersOf(result.volume!.id);
    expect(split.map((chapter) => chapter.id)).toEqual([second.id, third.id]);
    expect(split.map((chapter) => chapter.position)).toEqual([0, 1]);
  });

  it('merges documents, migrates references and invalidates duplicate-pid anchors', async () => {
    const sharedPid = randomUUID();
    const targetPid = randomUUID();
    const sourcePid = randomUUID();
    const second = await structure.createChapter(fixture.authorId, fixture.workId, fixture.volumeId, { title: '第二章' });
    await setDocument(fixture.chapterId, doc(paragraph(sharedPid, '目标一'), paragraph(targetPid, '目标二')));
    await setDocument(second.id, doc(paragraph(sourcePid, '来源一'), paragraph(sharedPid, '重复 pid')));
    await fixture.dataSource.query('UPDATE chapters SET word_target = 1000 WHERE id = $1', [fixture.chapterId]);
    await fixture.dataSource.query('UPDATE chapters SET word_target = 500 WHERE id = $1', [second.id]);

    const treeId = randomUUID();
    const nodeId = randomUUID();
    await fixture.dataSource.query('INSERT INTO plot_trees (id, work_id, title) VALUES ($1, $2, $3)', [
      treeId, fixture.workId, '主线'
    ]);
    await fixture.dataSource.query('INSERT INTO plot_nodes (id, tree_id, title) VALUES ($1, $2, $3)', [
      nodeId, treeId, '节点'
    ]);
    const anchorId = randomUUID();
    await fixture.dataSource.query(
      `INSERT INTO plot_node_text_anchors
        (id, work_id, tree_id, node_id, chapter_id, paragraph_pid, excerpt, status, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, '', 'active', $7)`,
      [anchorId, fixture.workId, treeId, nodeId, second.id, sharedPid, fixture.authorId]
    );
    const revisionId = randomUUID();
    await fixture.dataSource.query(
      `INSERT INTO revision_sets (id, chapter_id, base_version, actor_type, operations, status, ai_set)
       VALUES ($1, $2, 0, 'author', '[]', 'pending', false)`,
      [revisionId, second.id]
    );
    const commentId = randomUUID();
    await fixture.dataSource.query(
      `INSERT INTO comment_threads (id, chapter_id, anchor, content, author_id, status, anchor_status)
       VALUES ($1, $2, '{}', '评论', $3, 'open', 'attached')`,
      [commentId, second.id, fixture.authorId]
    );
    const todoId = randomUUID();
    await fixture.dataSource.query(
      `INSERT INTO todos (id, work_id, chapter_id, title, status)
       VALUES ($1, $2, $3, '来源章待办', 'open')`,
      [todoId, fixture.workId, second.id]
    );
    // 两章都有 version 0 快照：合并后必须顺延，不能违反 (chapter_id, version_no) 唯一约束
    await fixture.dataSource.query(
      `INSERT INTO version_snapshots (id, chapter_id, version_no, document, content_hash, change_type)
       VALUES ($1, $2, 0, '{"type":"doc","content":[]}', $3, 'auto'),
              ($4, $5, 0, '{"type":"doc","content":[]}', $3, 'auto')`,
      [randomUUID(), fixture.chapterId, 'a'.repeat(64), randomUUID(), second.id]
    );

    const result = await batch.execute(fixture.authorId, fixture.workId, {
      action: 'merge_chapters',
      ids: [fixture.chapterId, second.id],
      dry_run: false,
      payload: {}
    });
    expect(result.deleted_ids).toEqual([second.id]);
    expect(result.updated).toHaveLength(1);
    const merged = await fixture.dataSource.getRepository(ChapterEntity).findOneByOrFail({ id: fixture.chapterId });
    expect(merged.document.content?.map((node) => node.content?.[0]?.text)).toEqual([
      '目标一', '目标二', '来源一', '重复 pid'
    ]);
    expect(merged.word_target).toBe(1500);
    expect(merged.version).toBe(1);
    expect(await fixture.dataSource.getRepository(ChapterEntity).findOneBy({ id: second.id })).toBeNull();

    const [revision] = await fixture.dataSource.query('SELECT chapter_id FROM revision_sets WHERE id = $1', [revisionId]);
    expect(revision.chapter_id).toBe(fixture.chapterId);
    const [comment] = await fixture.dataSource.query(
      'SELECT chapter_id, anchor_status FROM comment_threads WHERE id = $1',
      [commentId]
    );
    expect(comment.chapter_id).toBe(fixture.chapterId);
    expect(comment.anchor_status).toBe('orphaned');
    const [todo] = await fixture.dataSource.query('SELECT chapter_id FROM todos WHERE id = $1', [todoId]);
    expect(todo.chapter_id).toBe(fixture.chapterId);
    const [anchor] = await fixture.dataSource.query(
      'SELECT chapter_id, status FROM plot_node_text_anchors WHERE id = $1',
      [anchorId]
    );
    expect(anchor.chapter_id).toBe(fixture.chapterId);
    expect(anchor.status).toBe('invalid');
    const snapshots = await fixture.dataSource.query(
      'SELECT version_no FROM version_snapshots WHERE chapter_id = $1 ORDER BY version_no ASC',
      [fixture.chapterId]
    );
    expect(snapshots.map((row: { version_no: number }) => row.version_no)).toEqual([0, 1]);
  });

  it('rolls back the whole batch when any id is not in the work', async () => {
    await expect(batch.execute(fixture.authorId, fixture.workId, {
      action: 'rename_sequential',
      ids: [fixture.chapterId, randomUUID()],
      dry_run: false,
      payload: { start: 1 }
    })).rejects.toMatchObject({ status: 404 });
    const [chapter] = await chaptersOf(fixture.volumeId);
    expect(chapter?.title).toBe('第一章');
  });
});
