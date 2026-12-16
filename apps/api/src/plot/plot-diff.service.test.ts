import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { randomUUID, createHash } from 'node:crypto';
import { ConflictException, NotFoundException } from '@nestjs/common';
import { createWritingFixture, destroyWritingFixture, type WritingFixture } from '../../test/writing-fixture';
import { PlotTreeService } from './plot-tree.service';
import { PlotVersionService } from './plot-version.service';
import { PlotDiffService } from './plot-diff.service';
import { AgentService } from '../agent/agent.service';
import { AiTaskEventBus } from '../ai/ai-task.sse';
import { AiTaskEntity } from '../database/ai-task.entity';
import { ChapterEntity } from '../database/chapter.entity';
import { PlotGenerationDraftEntity } from '../database/plot-generation-draft.entity';
import { PlotNodeEntity } from '../database/plot-node.entity';
import { PlotNodeTextAnchorEntity } from '../database/plot-node-text-anchor.entity';
import { PlotVersionEntity } from '../database/plot-version.entity';

// W17 T04/T05 增量建树服务测试（真实 PostgreSQL + Redis 队列桩）
// 覆盖：区间草稿创建、差异分类、默认只追加、合并前存版与可回滚、幂等、逐条修改/删除、非叶子删除拒绝。

let fixture: WritingFixture;
let plotTree: PlotTreeService;
let diffs: PlotDiffService;
let versions: PlotVersionService;
let enqueued: string[];
let treeId: string;
let firstChapterId: string;
let secondChapterId: string;

const audit = { record: vi.fn(async () => ({ id: randomUUID() })) };

beforeEach(async () => {
  fixture = await createWritingFixture();
  audit.record.mockClear();
  versions = new PlotVersionService(fixture.dataSource, audit as never);
  plotTree = new PlotTreeService(fixture.dataSource, audit as never);
  const agentService = new AgentService(fixture.dataSource, audit as never, {} as never, {} as never, {} as never, {} as never);
  enqueued = [];
  diffs = new PlotDiffService(
    fixture.dataSource,
    audit as never,
    agentService,
    { enqueue: vi.fn(async (taskId: string) => { enqueued.push(taskId); }), remove: vi.fn(async () => undefined) },
    new AiTaskEventBus(),
    versions
  );

  const tree = await plotTree.createTree(fixture.authorId, fixture.workId, { title: '主线' });
  treeId = tree.tree!.id;

  const chapterRepository = fixture.dataSource.getRepository(ChapterEntity);
  const first = await chapterRepository.findOneByOrFail({ id: fixture.chapterId });
  firstChapterId = first.id;
  const second = await chapterRepository.save(
    chapterRepository.create({
      id: randomUUID(),
      work_id: fixture.workId,
      volume_id: fixture.volumeId,
      title: '第二章',
      position: first.position + 1,
      document: {
        type: 'doc',
        content: [{ type: 'paragraph', content: [{ type: 'text', text: '第二章正文' }] }]
      } as never,
      version: 1,
      content_hash: createHash('sha256').update('第二章正文').digest('hex')
    })
  );
  secondChapterId = second.id;
});

afterEach(() => destroyWritingFixture(fixture));

async function createNode(title: string, content: string): Promise<string> {
  const created = await plotTree.createNode(fixture.authorId, fixture.workId, {
    title,
    content,
    position: { x: 0, y: 0 }
  });
  return created.node.id;
}

async function anchor(nodeId: string, chapterId: string): Promise<void> {
  const repository = fixture.dataSource.getRepository(PlotNodeTextAnchorEntity);
  await repository.save(
    repository.create({
      id: randomUUID(),
      work_id: fixture.workId,
      tree_id: treeId,
      node_id: nodeId,
      chapter_id: chapterId,
      paragraph_pid: `p-${randomUUID().slice(0, 8)}`,
      excerpt: '',
      status: 'active',
      invalid_reason: null,
      created_by: fixture.authorId
    })
  );
}

async function createPendingDiff(payload: unknown): Promise<string> {
  const { draft } = await diffs.create(fixture.authorId, fixture.workId, {
    from_chapter_id: firstChapterId,
    to_chapter_id: secondChapterId
  });
  const repository = fixture.dataSource.getRepository(PlotGenerationDraftEntity);
  await repository.update({ id: draft.id }, {
    status: 'succeeded',
    payload: payload as never
  });
  return draft.id;
}

describe('PlotDiffService', () => {
  it('按章节区间创建差异草稿：区间快照、合并文本与 plot_generate 任务', async () => {
    const { draft } = await diffs.create(fixture.authorId, fixture.workId, {
      from_chapter_id: firstChapterId,
      to_chapter_id: secondChapterId
    });
    expect(draft.source).toBe('novel_text');
    expect(draft.status).toBe('pending');
    expect(draft.source_range?.chapter_ids).toEqual([firstChapterId, secondChapterId]);
    expect(draft.input_text).toContain('第二章');
    expect(enqueued).toEqual([draft.task_id]);

    const task = await fixture.dataSource.getRepository(AiTaskEntity).findOneByOrFail({ id: draft.task_id! });
    expect(task.tool).toBe('plot_generate');
    expect(task.scope).toBe('plot');
    expect((task.input_summary as { mode?: string }).mode).toBe('diff');
  });

  it('差异逐条可见：新增/修改/待删三类，未完成草稿 409', async () => {
    const matched = await createNode('雨夜追踪', '旧正文');
    const stale = await createNode('旧场景', '旧场景正文');
    await anchor(matched, firstChapterId);
    await anchor(stale, firstChapterId);

    const { draft } = await diffs.create(fixture.authorId, fixture.workId, {
      from_chapter_id: firstChapterId,
      to_chapter_id: secondChapterId
    });
    await expect(diffs.getDiff(fixture.authorId, fixture.workId, draft.id)).rejects.toBeInstanceOf(ConflictException);

    const repository = fixture.dataSource.getRepository(PlotGenerationDraftEntity);
    await repository.update({ id: draft.id }, {
      status: 'succeeded',
      payload: {
        nodes: [
          { title: '雨夜追踪', summary: null, content: '新正文', parent_index: null },
          { title: '新支线', summary: null, content: '新支线正文', parent_index: null }
        ]
      }
    });

    const diff = await diffs.getDiff(fixture.authorId, fixture.workId, draft.id);
    expect(diff.counts).toEqual({ added: 1, modified: 1, removed: 1 });
    expect(diff.added[0]!.title).toBe('新支线');
    expect(diff.modified[0]!.matched_node_id).toBe(matched);
    expect(diff.modified[0]!.match_reason).toBe('title');
    expect(diff.removed[0]!.matched_node_id).toBe(stale);
    // 首次预览即落库，二次读取复用缓存
    const cached = await repository.findOneByOrFail({ id: draft.id });
    expect(cached.diff_json).not.toBeNull();
  });

  it('默认只追加：修改与待删不写树，合并前存版，重复提交幂等且可回滚', async () => {
    const matched = await createNode('雨夜追踪', '旧正文');
    const stale = await createNode('旧场景', '旧场景正文');
    await anchor(matched, firstChapterId);
    await anchor(stale, firstChapterId);
    const draftId = await createPendingDiff({
      nodes: [
        { title: '雨夜追踪', summary: null, content: '新正文', parent_index: null },
        { title: '新支线', summary: null, content: '新支线正文', parent_index: null }
      ]
    });

    const beforeMerge = (await plotTree.getTree(fixture.authorId, fixture.workId)).tree!.version;
    const merged = await diffs.merge(fixture.authorId, fixture.workId, draftId, { mode: 'append_only', items: [] });
    expect(merged.changed).toBe(true);
    expect(merged.added_node_ids).toHaveLength(1);
    expect(merged.updated_node_ids).toEqual([]);
    expect(merged.removed_node_ids).toEqual([]);
    expect(merged.version).toBe(beforeMerge + 1);
    expect(merged.pre_merge_version).toBe(1);
    expect(merged.post_merge_version).toBe(2);
    expect(merged.skipped_item_ids).toHaveLength(2);

    const nodeRepository = fixture.dataSource.getRepository(PlotNodeEntity);
    expect((await nodeRepository.findOneByOrFail({ id: matched })).content).toBe('旧正文');
    expect(await nodeRepository.findOneByOrFail({ id: stale })).toBeTruthy();
    expect(await nodeRepository.count({ where: { tree_id: treeId } })).toBe(3);

    const again = await diffs.merge(fixture.authorId, fixture.workId, draftId, { mode: 'append_only', items: [] });
    expect(again).toEqual(merged);
    expect(await nodeRepository.count({ where: { tree_id: treeId } })).toBe(3);

    await expect(
      diffs.merge(fixture.authorId, fixture.workId, draftId, { mode: 'append_only', items: [{ item_id: 'add-1', action: 'add' }] })
    ).rejects.toBeInstanceOf(ConflictException);

    // 合并后一键撤销：回到合并前版本
    const rolled = await versions.rollbackVersion(fixture.authorId, fixture.workId, merged.pre_merge_version!, { confirm: true });
    expect(rolled.changed).toBe(true);
    expect(await nodeRepository.count({ where: { tree_id: treeId } })).toBe(2);
    expect(await nodeRepository.findOneBy({ id: merged.added_node_ids[0]! })).toBeNull();
  });

  it('逐条选择可修改与删除：修改命中节点、删除叶子并统计失效锚点', async () => {
    const matched = await createNode('雨夜追踪', '旧正文');
    const stale = await createNode('旧场景', '旧场景正文');
    await anchor(matched, firstChapterId);
    await anchor(stale, firstChapterId);
    const draftId = await createPendingDiff({
      nodes: [{ title: '雨夜追踪', summary: null, content: '修订正文', parent_index: null }]
    });

    const diff = await diffs.getDiff(fixture.authorId, fixture.workId, draftId);
    const modifiedId = diff.modified.find((item) => item.matched_node_id === matched)!.id;
    const removedId = diff.removed.find((item) => item.matched_node_id === stale)!.id;

    const merged = await diffs.merge(fixture.authorId, fixture.workId, draftId, {
      mode: 'apply_selected',
      items: [
        { item_id: modifiedId, action: 'update' },
        { item_id: removedId, action: 'delete' }
      ]
    });
    expect(merged.changed).toBe(true);
    expect(merged.updated_node_ids).toEqual([matched]);
    expect(merged.removed_node_ids).toEqual([stale]);
    expect(merged.removed_anchors).toBe(1);

    const nodeRepository = fixture.dataSource.getRepository(PlotNodeEntity);
    expect((await nodeRepository.findOneByOrFail({ id: matched })).content).toBe('修订正文');
    expect(await nodeRepository.findOneBy({ id: stale })).toBeNull();
    // 合并前 + 合并后各一个版本
    const versionRepository = fixture.dataSource.getRepository(PlotVersionEntity);
    expect(await versionRepository.count({ where: { tree_id: treeId } })).toBe(2);
  });

  it('匹配错误可手工改挂：新增项按 update 覆盖指定节点，不新建节点', async () => {
    const target = await createNode('手工场景', '手工正文');
    const draftId = await createPendingDiff({
      nodes: [{ title: '新支线', summary: null, content: '新支线正文', parent_index: null }]
    });

    const diff = await diffs.getDiff(fixture.authorId, fixture.workId, draftId);
    const addedId = diff.added[0]!.id;
    const merged = await diffs.merge(fixture.authorId, fixture.workId, draftId, {
      mode: 'apply_selected',
      items: [{ item_id: addedId, action: 'update', node_id: target }]
    });
    expect(merged.added_node_ids).toEqual([]);
    expect(merged.updated_node_ids).toEqual([target]);

    const nodeRepository = fixture.dataSource.getRepository(PlotNodeEntity);
    const node = await nodeRepository.findOneByOrFail({ id: target });
    expect(node.title).toBe('新支线');
    expect(node.content).toBe('新支线正文');
    expect(await nodeRepository.count({ where: { tree_id: treeId } })).toBe(1);
  });

  it('删除非叶子节点整体回滚：同批修改不落库、版本不变', async () => {
    const parent = await createNode('旧场景', '旧正文');
    await plotTree.createNode(fixture.authorId, fixture.workId, {
      title: '子场景',
      content: '子正文',
      parent_id: parent,
      position: { x: 0, y: 0 }
    });
    const matched = await createNode('雨夜追踪', '旧正文');
    await anchor(parent, firstChapterId);
    await anchor(matched, firstChapterId);
    const draftId = await createPendingDiff({
      nodes: [
        { title: '雨夜追踪', summary: null, content: '修订正文', parent_index: null },
        { title: '全新节点', summary: null, content: '全新正文', parent_index: null }
      ]
    });

    const diff = await diffs.getDiff(fixture.authorId, fixture.workId, draftId);
    const modifiedId = diff.modified.find((item) => item.matched_node_id === matched)!.id;
    expect(diff.removed.map((item) => item.matched_node_id)).toContain(parent);
    const beforeMerge = (await plotTree.getTree(fixture.authorId, fixture.workId)).tree!.version;

    await expect(
      diffs.merge(fixture.authorId, fixture.workId, draftId, {
        mode: 'apply_selected',
        items: [
          { item_id: modifiedId, action: 'update' },
          { item_id: `del-${parent}`, action: 'delete' }
        ]
      })
    ).rejects.toMatchObject({ response: { details: { code: 'PLOT_DIFF_NODE_NOT_LEAF' } } });

    const nodeRepository = fixture.dataSource.getRepository(PlotNodeEntity);
    expect((await nodeRepository.findOneByOrFail({ id: matched })).content).toBe('旧正文');
    const tree = await plotTree.getTree(fixture.authorId, fixture.workId);
    expect(tree.tree!.version).toBe(beforeMerge);
    const versionRepository = fixture.dataSource.getRepository(PlotVersionEntity);
    expect(await versionRepository.count({ where: { tree_id: treeId } })).toBe(0);
  });

  it('跨作者 404，其他作品草稿 404', async () => {
    const draftId = await createPendingDiff({
      nodes: [{ title: '新支线', summary: null, content: '正文', parent_index: null }]
    });
    await expect(diffs.getDiff(fixture.otherAuthorId, fixture.workId, draftId)).rejects.toBeInstanceOf(NotFoundException);
    await expect(diffs.getDiff(fixture.authorId, randomUUID(), draftId)).rejects.toBeInstanceOf(NotFoundException);
  });
});
