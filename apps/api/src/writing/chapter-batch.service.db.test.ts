import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createWritingFixture, destroyWritingFixture, type WritingFixture } from '../../test/writing-fixture';
import { AuditService } from '../revision/audit.service';
import { ChapterBatchService } from './chapter-batch.service';
import { StructureService } from './structure.service';

// M3c-9 T05 批量结构操作数据库级用例（需真实 PostgreSQL，待 CI 执行）：
// 覆盖四类动作、事务回滚（跨作品 id 整体拒绝）、合并章节的正文拼接与锚点迁移/标失效、待办改挂。
// 本地无 PostgreSQL 时该文件随 api 项目整体不跑（globalSetup 依赖测试库）。
let fixture: WritingFixture;
let service: ChapterBatchService;
let structure: StructureService;

const pid = (n: number): string => `00000000-0000-4000-8000-00000000000${n}`;

function paragraph(text: string, blockPid: string): Record<string, unknown> {
  return { type: 'paragraph', attrs: { pid: blockPid }, content: [{ type: 'text', text }] };
}

async function createChapter(title: string): Promise<string> {
  const chapter = await structure.createChapter(fixture.authorId, fixture.workId, fixture.volumeId, { title });
  return chapter.id;
}

async function setDocument(chapterId: string, blocks: Array<Record<string, unknown>>): Promise<void> {
  await fixture.dataSource.query(
    'UPDATE chapters SET document = $2::jsonb WHERE id = $1',
    [chapterId, JSON.stringify({ type: 'doc', content: blocks })]
  );
}

async function insertPlotAnchor(chapterId: string, paragraphPid: string): Promise<string> {
  // plot_trees 有 uq_plot_trees_work（每作品一棵树），同一作品内复用，避免重复插入撞唯一约束
  const trees = await fixture.dataSource.query<Array<{ id: string }>>(
    'SELECT id FROM plot_trees WHERE work_id = $1',
    [fixture.workId]
  );
  let treeId = trees[0]?.id;
  if (!treeId) {
    treeId = randomUUID();
    await fixture.dataSource.query(
      `INSERT INTO plot_trees (id, work_id, title) VALUES ($1, $2, '主线')`,
      [treeId, fixture.workId]
    );
  }
  const nodeId = randomUUID();
  const anchorId = randomUUID();
  await fixture.dataSource.query(
    `INSERT INTO plot_nodes (id, tree_id, title) VALUES ($1, $2, '节点')`,
    [nodeId, treeId]
  );
  await fixture.dataSource.query(
    `INSERT INTO plot_node_text_anchors (id, work_id, tree_id, node_id, chapter_id, paragraph_pid, created_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7)`,
    [anchorId, fixture.workId, treeId, nodeId, chapterId, paragraphPid, fixture.authorId]
  );
  return anchorId;
}

beforeEach(async () => {
  fixture = await createWritingFixture();
  service = new ChapterBatchService(fixture.dataSource, new AuditService(fixture.dataSource));
  structure = new StructureService(fixture.dataSource);
});
afterEach(() => destroyWritingFixture(fixture));

describe('ChapterBatchService（真实 PostgreSQL）', () => {
  it('move_to_volume：移到目标卷并排在既有章之后', async () => {
    const targetVolumeId = (await structure.createVolume(fixture.authorId, fixture.workId, { title: '第二卷' })).id;
    const existingId = (await structure.createChapter(fixture.authorId, fixture.workId, targetVolumeId, { title: '既有章' })).id;

    const response = await service.execute(fixture.authorId, fixture.workId, {
      action: 'move_to_volume',
      ids: [fixture.chapterId],
      payload: { volume_id: targetVolumeId }
    });

    expect(response.updated).toEqual([fixture.chapterId]);
    expect(response.failed).toEqual([]);
    expect(response.result?.volume_id).toBe(targetVolumeId);
    const rows = await fixture.dataSource.query<Array<{ id: string; volume_id: string; position: number }>>(
      'SELECT id, volume_id, position FROM chapters WHERE work_id = $1 ORDER BY volume_id, position',
      [fixture.workId]
    );
    const moved = rows.find((row) => row.id === fixture.chapterId);
    const existing = rows.find((row) => row.id === existingId);
    expect(moved?.volume_id).toBe(targetVolumeId);
    expect(moved!.position).toBeGreaterThan(existing!.position);
  });

  it('rename_sequential：按选中顺序连续编号', async () => {
    const secondId = await createChapter('第二章');
    const thirdId = await createChapter('第三章');

    await service.execute(fixture.authorId, fixture.workId, {
      action: 'rename_sequential',
      ids: [thirdId, fixture.chapterId, secondId],
      payload: { start: 4 }
    });

    const rows = await fixture.dataSource.query<Array<{ id: string; title: string }>>(
      'SELECT id, title FROM chapters WHERE id = ANY($1::uuid[])',
      [[thirdId, fixture.chapterId, secondId]]
    );
    const titles = new Map(rows.map((row) => [row.id, row.title]));
    expect(titles.get(thirdId)).toBe('第 4 章');
    expect(titles.get(fixture.chapterId)).toBe('第 5 章');
    expect(titles.get(secondId)).toBe('第 6 章');
  });

  it('split_volume：新建默认命名卷并把选中章按文档顺序移入', async () => {
    const secondId = await createChapter('第二章');

    const response = await service.execute(fixture.authorId, fixture.workId, {
      action: 'split_volume',
      ids: [secondId, fixture.chapterId]
    });

    const volumeId = response.result?.volume_id as string;
    expect(volumeId).toBeTruthy();
    const volumes = await fixture.dataSource.query<Array<{ title: string }>>(
      'SELECT title FROM volumes WHERE id = $1',
      [volumeId]
    );
    expect(volumes[0]?.title).toBe('新卷 2');
    const chapters = await fixture.dataSource.query<Array<{ id: string; position: number }>>(
      'SELECT id, position FROM chapters WHERE volume_id = $1 ORDER BY position',
      [volumeId]
    );
    expect(chapters.map((chapter) => chapter.id)).toEqual([fixture.chapterId, secondId]);
    expect(chapters.map((chapter) => chapter.position)).toEqual([0, 1]);
  });

  it('merge_chapters：按顺序拼接正文、保留首章、锚点迁移或标失效、待办改挂', async () => {
    const secondId = await createChapter('第二章');
    await setDocument(fixture.chapterId, [paragraph('甲段', pid(1))]);
    await setDocument(secondId, [paragraph('乙段', pid(2))]);
    const keptAnchor = await insertPlotAnchor(secondId, pid(2));
    const lostAnchor = await insertPlotAnchor(secondId, pid(9));
    await fixture.dataSource.query(
      `INSERT INTO todos (id, work_id, chapter_id, title, status) VALUES ($1, $2, $3, '待办', 'open')`,
      [randomUUID(), fixture.workId, secondId]
    );

    const response = await service.execute(fixture.authorId, fixture.workId, {
      action: 'merge_chapters',
      ids: [secondId, fixture.chapterId]
    });

    expect(response.updated).toEqual([fixture.chapterId]);
    expect(response.result).toMatchObject({ chapter_id: fixture.chapterId, invalidated_anchors: 1 });

    const survivor = await fixture.dataSource.query<Array<{ document: { content: unknown[] }; version: number }>>(
      'SELECT document, version FROM chapters WHERE id = $1',
      [fixture.chapterId]
    );
    expect(survivor[0]?.document.content).toHaveLength(2);
    expect(survivor[0]?.version).toBe(1);

    const absorbed = await fixture.dataSource.query<Array<{ count: string }>>(
      'SELECT count(*)::text AS count FROM chapters WHERE id = $1',
      [secondId]
    );
    expect(absorbed[0]?.count).toBe('0');

    const anchors = await fixture.dataSource.query<Array<{ id: string; chapter_id: string; status: string; invalid_reason: string | null }>>(
      'SELECT id, chapter_id, status, invalid_reason FROM plot_node_text_anchors ORDER BY id'
    );
    const kept = anchors.find((anchor) => anchor.id === keptAnchor);
    const lost = anchors.find((anchor) => anchor.id === lostAnchor);
    expect(kept).toMatchObject({ chapter_id: fixture.chapterId, status: 'active' });
    expect(lost).toMatchObject({ chapter_id: fixture.chapterId, status: 'invalid', invalid_reason: 'pid_missing' });

    const todos = await fixture.dataSource.query<Array<{ chapter_id: string }>>(
      'SELECT chapter_id FROM todos WHERE work_id = $1',
      [fixture.workId]
    );
    expect(todos[0]?.chapter_id).toBe(fixture.chapterId);
  });

  it('merge_chapters：少于 2 章返回 422', async () => {
    await expect(service.execute(fixture.authorId, fixture.workId, {
      action: 'merge_chapters',
      ids: [fixture.chapterId]
    })).rejects.toMatchObject({ status: 422 });
  });

  it('跨作品或不存在的 id 整体拒绝，事务回滚不留半完成', async () => {
    const secondId = await createChapter('第二章');
    const before = await fixture.dataSource.query<Array<{ id: string; title: string }>>(
      'SELECT id, title FROM chapters WHERE work_id = $1 ORDER BY id',
      [fixture.workId]
    );

    await expect(service.execute(fixture.authorId, fixture.workId, {
      action: 'rename_sequential',
      ids: [fixture.chapterId, randomUUID()]
    })).rejects.toMatchObject({ status: 404 });

    // 另一作者的作品整体 404
    await expect(service.execute(fixture.otherAuthorId, fixture.workId, {
      action: 'rename_sequential',
      ids: [fixture.chapterId, secondId]
    })).rejects.toMatchObject({ status: 404 });

    const after = await fixture.dataSource.query<Array<{ id: string; title: string }>>(
      'SELECT id, title FROM chapters WHERE work_id = $1 ORDER BY id',
      [fixture.workId]
    );
    expect(after).toEqual(before);
  });
});
