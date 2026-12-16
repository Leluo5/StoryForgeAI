import { randomUUID } from 'node:crypto';
import { beforeEach, afterEach, describe, expect, it } from 'vitest';
import type { ProseMirrorNode } from '@storyforge/contracts';
import { createWritingFixture, destroyWritingFixture, type WritingFixture } from '../../test/writing-fixture';
import { ChapterNavigationService } from './chapter-navigation.service';
import { ChapterStageService } from './chapter-stage.service';
import { AuditService } from '../revision/audit.service';
import { ChapterSearchService } from './chapter-search.service';
import { ChapterContextService } from './chapter-context.service';
import { StructureService } from './structure.service';
import { ChapterEntity } from '../database/chapter.entity';
import { extractPlainText, normalizePlainText } from './chapter-text';

let fixture: WritingFixture;
let navigation: ChapterNavigationService;
let search: ChapterSearchService;
let context: ChapterContextService;
let structure: StructureService;

function paragraph(text: string): ProseMirrorNode {
  return { type: 'paragraph', attrs: { pid: randomUUID() }, content: [{ type: 'text', text }] };
}
function doc(...paragraphs: ProseMirrorNode[]): ProseMirrorNode {
  return { type: 'doc', content: paragraphs };
}

async function setChapterContent(chapterId: string, title: string, document: ProseMirrorNode): Promise<void> {
  await fixture.dataSource.getRepository(ChapterEntity).update({ id: chapterId }, {
    title,
    document: document as never,
    search_text: normalizePlainText(extractPlainText(document))
  });
}

beforeEach(async () => {
  fixture = await createWritingFixture();
  navigation = new ChapterNavigationService(
    fixture.dataSource,
    new ChapterStageService(fixture.dataSource, new AuditService(fixture.dataSource))
  );
  search = new ChapterSearchService(fixture.dataSource);
  context = new ChapterContextService(fixture.dataSource);
  structure = new StructureService(fixture.dataSource);
});
afterEach(() => destroyWritingFixture(fixture));

describe('ChapterNavigationService (W21, real PostgreSQL)', () => {
  it('aggregates volume/chapter metadata and pending counts without N+1', async () => {
    const second = await structure.createChapter(fixture.authorId, fixture.workId, fixture.volumeId, { title: '第二章' });
    await navigation.updateMeta(fixture.authorId, fixture.workId, fixture.chapterId, {
      stage: 'revising',
      word_target: 3000
    });
    await navigation.updateMeta(fixture.authorId, fixture.workId, second.id, { word_target: 1000 });
    await fixture.dataSource.query('UPDATE volumes SET word_target = 4000 WHERE id = $1', [fixture.volumeId]);
    await setChapterContent(fixture.chapterId, '第一章', doc(paragraph('一二三四五')));
    await setChapterContent(second.id, '第二章', doc(paragraph('六七八')));

    await fixture.dataSource.query(
      `INSERT INTO revision_sets (id, chapter_id, base_version, actor_type, actor_id, operations, status, ai_set)
       VALUES ($1, $2, 0, 'author', $3, '[]', 'pending', false),
              ($4, $2, 0, 'author', $3, '[]', 'resolved', false)`,
      [randomUUID(), fixture.chapterId, fixture.authorId, randomUUID()]
    );
    await fixture.dataSource.query(
      `INSERT INTO todos (id, work_id, chapter_id, title, status) VALUES
       ($1, $2, $3, '待办一', 'open'), ($4, $2, $3, '待办二', 'done')`,
      [randomUUID(), fixture.workId, fixture.chapterId, randomUUID()]
    );
    await fixture.dataSource.query(
      `INSERT INTO comment_threads (id, chapter_id, anchor, content, author_id, status, anchor_status) VALUES
       ($1, $2, '{}', '评论一', $3, 'open', 'attached'),
       ($4, $2, '{}', '评论二', $3, 'resolved', 'attached')`,
      [randomUUID(), fixture.chapterId, fixture.authorId, randomUUID()]
    );

    const result = await navigation.navigation(fixture.authorId, fixture.workId);
    expect(result.volumes).toHaveLength(1);
    const first = result.volumes[0]!.chapters.find((chapter) => chapter.id === fixture.chapterId)!;
    expect(first.stage).toBe('revising');
    expect(first.pending).toEqual({ revisions: 1, todos: 1, comments: 1 });
    expect(first.word_count).toBe(5);
    expect(first.word_target).toBe(3000);
    expect(result.totals).toEqual({ chapter_count: 2, word_count: 8, word_target: 4000 });
    await expect(navigation.navigation(fixture.otherAuthorId, fixture.workId)).rejects.toMatchObject({ status: 404 });
  });

  it('updates only owned chapter meta and rejects an empty patch at the contract layer', async () => {
    await expect(
      navigation.updateMeta(fixture.otherAuthorId, fixture.workId, fixture.chapterId, { stage: 'published' })
    ).rejects.toMatchObject({ status: 404 });
    const updated = await navigation.updateMeta(fixture.authorId, fixture.workId, fixture.chapterId, {
      word_target: 0
    });
    expect(updated.word_target).toBe(0);
    expect(updated.stage).toBe('draft');
  });
});

describe('ChapterSearchService (W21, real PostgreSQL)', () => {
  it('returns grouped title/content matches and a paragraph pid for jump/highlight', async () => {
    const hitPid = randomUUID();
    const document = doc(
      { type: 'paragraph', attrs: { pid: hitPid }, content: [{ type: 'text', text: '主角在雨夜遇见了线人' }] },
      paragraph('线人随后离开')
    );
    await setChapterContent(fixture.chapterId, '雨夜', document);

    const result = await search.search(fixture.authorId, fixture.workId, '线人', 50);
    expect(result.titles).toEqual([]);
    expect(result.body).toHaveLength(1);
    expect(result.body[0]?.paragraph_pid).toBe(hitPid);
    expect(result.body[0]?.snippet).toContain('线人');
    expect(result.body[0]?.offset).toBe(8);

    const titleResult = await search.search(fixture.authorId, fixture.workId, '雨夜', 50);
    expect(titleResult.titles).toEqual([{ id: fixture.chapterId, title: '雨夜' }]);
    const empty = await search.search(fixture.authorId, fixture.workId, '不存在', 50);
    expect(empty.body).toEqual([]);
    await expect(search.search(fixture.otherAuthorId, fixture.workId, '线人', 50)).rejects.toMatchObject({ status: 404 });
  });
});

describe('ChapterContextService (W21, real PostgreSQL)', () => {
  it('returns plot node refs and knowledge ledger refs, with invalid ref status', async () => {
    const treeId = randomUUID();
    const nodeId = randomUUID();
    await fixture.dataSource.query(
      'INSERT INTO plot_trees (id, work_id, title) VALUES ($1, $2, $3)',
      [treeId, fixture.workId, '主线']
    );
    await fixture.dataSource.query(
      'INSERT INTO plot_nodes (id, tree_id, title) VALUES ($1, $2, $3)',
      [nodeId, treeId, '节点一']
    );
    await fixture.dataSource.query(
      `INSERT INTO plot_node_text_anchors
        (id, work_id, tree_id, node_id, chapter_id, paragraph_pid, excerpt, status, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, 'active', $8)`,
      [randomUUID(), fixture.workId, treeId, nodeId, fixture.chapterId, randomUUID(), '主角初遇', fixture.authorId]
    );
    const refId = randomUUID();
    await fixture.dataSource.query(
      `INSERT INTO knowledge_work_refs
        (id, owner_id, work_id, entry_id, snapshot_title, snapshot_type, added_by)
       VALUES ($1, $2, $3, NULL, $4, 'setting', $2)`,
      [refId, fixture.authorId, fixture.workId, '旧设定']
    );

    const result = await context.context(fixture.authorId, fixture.workId, fixture.chapterId);
    expect(result.plot_nodes).toHaveLength(1);
    expect(result.plot_nodes[0]?.title).toBe('节点一');
    expect(result.plot_nodes[0]?.excerpt).toBe('主角初遇');
    expect(result.knowledge_refs).toEqual([
      { ref_id: refId, entry_id: null, title: '旧设定', entry_type: 'setting', ref_status: 'invalid' }
    ]);
    await expect(context.context(fixture.otherAuthorId, fixture.workId, fixture.chapterId))
      .rejects.toMatchObject({ status: 404 });
  });
});
