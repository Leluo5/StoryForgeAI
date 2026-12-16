import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createWritingFixture, destroyWritingFixture, type WritingFixture } from '../../test/writing-fixture';
import { NavigationService } from './navigation.service';
import { StructureService } from './structure.service';
import { countDocumentCharacters } from './work.service';

// M3c-9 T01/T06 聚合接口数据库级用例（需真实 PostgreSQL，待 CI 执行）：
// 覆盖未处理修订/待办/评论计数口径、阶段与目标列回读、卷汇总 = 章之和、跨作者 404；
// T06：章/卷目标写入与清空、字数与 /tree 及单章读取同源。
// 本地无 PostgreSQL 时该文件随 api 项目整体不跑（globalSetup 依赖测试库）。
let fixture: WritingFixture;
let service: NavigationService;
let secondChapterId: string;

async function insertRevisionSet(chapterId: string, status: string): Promise<void> {
  await fixture.dataSource.query(
    `INSERT INTO revision_sets (id, chapter_id, base_version, actor_type, operations, status)
     VALUES ($1, $2, 0, 'author', '[]'::jsonb, $3)`,
    [randomUUID(), chapterId, status]
  );
}

async function insertTodo(chapterId: string | null, status: string): Promise<void> {
  await fixture.dataSource.query(
    `INSERT INTO todos (id, work_id, chapter_id, title, status) VALUES ($1, $2, $3, '待办', $4)`,
    [randomUUID(), fixture.workId, chapterId, status]
  );
}

async function insertComment(chapterId: string, status: string): Promise<void> {
  await fixture.dataSource.query(
    `INSERT INTO comment_threads (id, chapter_id, anchor, content, author_id, status)
     VALUES ($1, $2, '{}'::jsonb, '评论', $3, $4)`,
    [randomUUID(), chapterId, fixture.authorId, status]
  );
}

beforeEach(async () => {
  fixture = await createWritingFixture();
  service = new NavigationService(fixture.dataSource);
  secondChapterId = (await new StructureService(fixture.dataSource).createChapter(
    fixture.authorId, fixture.workId, fixture.volumeId, { title: '第二章' }
  )).id;
});
afterEach(() => destroyWritingFixture(fixture));

describe('NavigationService（真实 PostgreSQL）', () => {
  it('返回卷/章两级，阶段与目标取列，字数与 countDocumentCharacters 同源', async () => {
    await fixture.dataSource.query(
      `UPDATE chapters SET stage = 'revising', word_target = 3000 WHERE id = $1`,
      [fixture.chapterId]
    );

    const result = await service.getNavigation(fixture.authorId, fixture.workId);

    expect(result.work_id).toBe(fixture.workId);
    expect(result.volumes).toHaveLength(1);
    const volume = result.volumes[0]!;
    expect(volume.type).toBe('volume');
    expect(volume.stage).toBeNull();
    expect(volume.chapters.map((chapter) => chapter.id)).toEqual([fixture.chapterId, secondChapterId]);

    const first = volume.chapters[0]!;
    expect(first.stage).toBe('revising');
    expect(first.wordTarget).toBe(3000);
    expect(first.wordCount).toBe(0);
    expect(volume.chapters[1]!.stage).toBe('draft');
    expect(volume.chapters[1]!.wordTarget).toBe(0);

    const rows = await fixture.dataSource.query<{ document: unknown }[]>(
      'SELECT document FROM chapters WHERE id = $1',
      [fixture.chapterId]
    );
    expect(first.wordCount).toBe(countDocumentCharacters(rows[0]?.document));
    expect(volume.wordCount).toBe(volume.chapters.reduce((sum, chapter) => sum + chapter.wordCount, 0));
    expect(volume.lastEditedAt).not.toBeNull();
  });

  it('未处理修订/未完成待办/未解决评论按章计数，已处理态不计入', async () => {
    await insertRevisionSet(fixture.chapterId, 'pending');
    await insertRevisionSet(fixture.chapterId, 'partially_resolved');
    await insertRevisionSet(fixture.chapterId, 'resolved');
    await insertTodo(fixture.chapterId, 'open');
    await insertTodo(fixture.chapterId, 'in_progress');
    await insertTodo(fixture.chapterId, 'done');
    await insertTodo(null, 'open');
    await insertComment(fixture.chapterId, 'open');
    await insertComment(fixture.chapterId, 'reopened');
    await insertComment(fixture.chapterId, 'resolved');
    await insertComment(secondChapterId, 'open');

    const result = await service.getNavigation(fixture.authorId, fixture.workId);
    const volume = result.volumes[0]!;

    expect(volume.chapters[0]!.pending).toEqual({ revisions: 2, todos: 2, comments: 2 });
    expect(volume.chapters[1]!.pending).toEqual({ revisions: 0, todos: 0, comments: 1 });
    expect(volume.pending).toEqual({ revisions: 2, todos: 2, comments: 3 });
  });

  it('跨作者与不存在的作品返回 404', async () => {
    await expect(service.getNavigation(fixture.otherAuthorId, fixture.workId))
      .rejects.toMatchObject({ status: 404 });
    await expect(service.getNavigation(fixture.authorId, randomUUID()))
      .rejects.toMatchObject({ status: 404 });
  });

  it('M3c-9 T06：章/卷目标可写并原样回读，字数与 /tree、单章读取同源', async () => {
    await fixture.dataSource.query(
      'UPDATE chapters SET document = $2::jsonb WHERE id = $1',
      [fixture.chapterId, JSON.stringify({
        type: 'doc',
        content: [{ type: 'paragraph', attrs: { pid: randomUUID() }, content: [{ type: 'text', text: '雨夜 归人' }] }]
      })]
    );
    const structure = new StructureService(fixture.dataSource);
    const volumeTarget = await structure.setVolumeWordTarget(fixture.authorId, fixture.workId, fixture.volumeId, 8000);
    expect(volumeTarget).toEqual({ id: fixture.volumeId, word_target: 8000 });
    const chapterTarget = await structure.setChapterWordTarget(fixture.authorId, fixture.workId, fixture.chapterId, 3000);
    expect(chapterTarget).toEqual({ id: fixture.chapterId, word_target: 3000 });

    const navigation = await service.getNavigation(fixture.authorId, fixture.workId);
    const volume = navigation.volumes[0]!;
    const node = volume.chapters.find((chapter) => chapter.id === fixture.chapterId)!;
    expect(node.wordTarget).toBe(3000);
    expect(volume.wordTarget).toBe(8000);
    // 目标为 0 的原样返回 0（前端据此不渲染进度点）
    expect(volume.chapters.find((chapter) => chapter.id === secondChapterId)!.wordTarget).toBe(0);

    const tree = await structure.tree(fixture.authorId, fixture.workId);
    const treeChapter = tree.chapters.find((chapter) => chapter.id === fixture.chapterId)!;
    const single = await structure.getChapter(fixture.authorId, fixture.workId, fixture.chapterId);
    expect(node.wordCount).toBe(treeChapter.word_count);
    expect(node.wordCount).toBe(single.word_count);
    expect(volume.wordCount).toBe(volume.chapters.reduce((sum, chapter) => sum + chapter.wordCount, 0));
  });

  it('M3c-9 T06：目标写 0 即清空，跨作者写入 404', async () => {
    const structure = new StructureService(fixture.dataSource);
    await structure.setChapterWordTarget(fixture.authorId, fixture.workId, fixture.chapterId, 1200);
    await structure.setChapterWordTarget(fixture.authorId, fixture.workId, fixture.chapterId, 0);
    const navigation = await service.getNavigation(fixture.authorId, fixture.workId);
    expect(navigation.volumes[0]!.chapters.find((chapter) => chapter.id === fixture.chapterId)!.wordTarget).toBe(0);

    await expect(structure.setChapterWordTarget(fixture.otherAuthorId, fixture.workId, fixture.chapterId, 500))
      .rejects.toMatchObject({ status: 404 });
    await expect(structure.setVolumeWordTarget(fixture.authorId, fixture.workId, randomUUID(), 500))
      .rejects.toMatchObject({ status: 404 });
  });

  it('M3c-9 T02：阶段四态可写并原样回读，跨作者写入 404', async () => {
    const structure = new StructureService(fixture.dataSource);
    for (const stage of ['revising', 'pending_publish', 'published', 'draft'] as const) {
      const updated = await structure.setChapterStage(fixture.authorId, fixture.workId, fixture.chapterId, stage);
      expect(updated).toEqual({ id: fixture.chapterId, stage });
      const navigation = await service.getNavigation(fixture.authorId, fixture.workId);
      expect(navigation.volumes[0]!.chapters.find((chapter) => chapter.id === fixture.chapterId)!.stage).toBe(stage);
      // 阶段是章节级概念，卷节点恒为 null，不与发布态混用
      expect(navigation.volumes[0]!.stage).toBeNull();
    }

    await expect(structure.setChapterStage(fixture.otherAuthorId, fixture.workId, fixture.chapterId, 'revising'))
      .rejects.toMatchObject({ status: 404 });
  });
});
