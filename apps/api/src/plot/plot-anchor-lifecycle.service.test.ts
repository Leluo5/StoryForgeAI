import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ConflictException, NotFoundException, UnprocessableEntityException } from '@nestjs/common';
import type { FindOptionsWhere } from 'typeorm';
import { createWritingFixture, destroyWritingFixture, type WritingFixture } from '../../test/writing-fixture';
import { ChapterEntity } from '../database/chapter.entity';
import { PlotAnchorEventEntity } from '../database/plot-anchor-event.entity';
import { PlotNodeTextAnchorEntity } from '../database/plot-node-text-anchor.entity';
import { PlotNodeEntity } from '../database/plot-node.entity';
import { PlotTreeEntity } from '../database/plot-tree.entity';
import { PlotAnchorService } from './plot-anchor.service';
import { PlotAnchorLifecycleService } from './plot-anchor-lifecycle.service';

// W25b F4 §2.11 锚点后半程（真实 PostgreSQL）
// 覆盖：段落缺失自动失效 + 事件、同 pid 恢复自动生效、手工解除不自动恢复、
//       重挂/跨章 409/pid 不存在 422、批量、章节保存后防抖校验、越权 404、
//       TS-10 并发竞态（校验读到之后锚点被删 / 被并发改写时不得复活或覆盖）。

let fixture: WritingFixture;
let service: PlotAnchorLifecycleService;
let anchors: PlotAnchorService;
let treeId: string;
let nodeId: string;
const audit = { record: async () => ({ id: randomUUID() }) };

beforeEach(async () => {
  fixture = await createWritingFixture();
  service = new PlotAnchorLifecycleService(fixture.dataSource, audit as never);
  anchors = new PlotAnchorService(fixture.dataSource, audit as never);
  const trees = fixture.dataSource.getRepository(PlotTreeEntity);
  const tree = await trees.save(
    trees.create({ id: randomUUID(), work_id: fixture.workId, title: '主线', source: 'manual', schema_version: 2, version: 1 })
  );
  treeId = tree.id;
  const nodes = fixture.dataSource.getRepository(PlotNodeEntity);
  const node = await nodes.save(
    nodes.create({
      id: randomUUID(),
      tree_id: tree.id,
      parent_id: null,
      sibling_order: 0,
      title: '雨夜',
      summary: null,
      content: '',
      attributes: {},
      position_x: 0,
      position_y: 0,
      group_id: null,
      origin: 'manual'
    })
  );
  nodeId = node.id;
});

afterEach(async () => {
  vi.restoreAllMocks();
  await fixture.dataSource.getRepository(PlotAnchorEventEntity).delete({ work_id: fixture.workId });
  await fixture.dataSource.getRepository(PlotNodeTextAnchorEntity).delete({ work_id: fixture.workId });
  await destroyWritingFixture(fixture);
});

async function setParagraphs(pids: string[]): Promise<void> {
  await fixture.dataSource.getRepository(ChapterEntity).update(
    { id: fixture.chapterId },
    {
      document: {
        type: 'doc',
        content: pids.map((pid) => ({
          type: 'paragraph',
          attrs: { pid },
          content: [{ type: 'text', text: `段落 ${pid}` }]
        }))
      } as never
    }
  );
}

async function addChapter(pids: string[]): Promise<string> {
  const repo = fixture.dataSource.getRepository(ChapterEntity);
  const chapter = await repo.save(
    repo.create({
      id: randomUUID(),
      work_id: fixture.workId,
      volume_id: fixture.volumeId,
      title: '第二章',
      position: 1,
      document: {
        type: 'doc',
        content: pids.map((pid) => ({ type: 'paragraph', attrs: { pid }, content: [{ type: 'text', text: pid }] }))
      } as never,
      version: 1,
      content_hash: 'b'.repeat(64)
    })
  );
  return chapter.id;
}

async function createAnchor(pid: string, chapterId = fixture.chapterId): Promise<string> {
  const created = await anchors.createAnchor(fixture.authorId, fixture.workId, nodeId, {
    chapter_id: chapterId,
    paragraph_pid: pid,
    excerpt: `段落 ${pid}`
  });
  return created.anchor.id;
}

async function events(anchorId: string): Promise<PlotAnchorEventEntity[]> {
  return fixture.dataSource.getRepository(PlotAnchorEventEntity).find({
    where: { anchor_id: anchorId },
    order: { created_at: 'ASC' }
  });
}

async function anchorRows(anchorId: string): Promise<PlotNodeTextAnchorEntity[]> {
  return fixture.dataSource.getRepository(PlotNodeTextAnchorEntity).find({ where: { id: anchorId } });
}

/**
 * TS-10 竞态注入：在校验「读完锚点、尚未回写」的窗口里执行一次并发写。
 * TypeORM 的 EntityManager 按实体缓存 Repository 实例，服务内拿到的就是被 spy 的这个实例。
 */
async function concurrentWriteBetweenValidationReadAndWrite(write: () => Promise<unknown>): Promise<void> {
  const repository = fixture.dataSource.getRepository(PlotNodeTextAnchorEntity);
  const originalFind = repository.find.bind(repository);
  vi.spyOn(repository, 'find').mockImplementationOnce(async (options) => {
    const rows = await originalFind(options);
    await write();
    return rows;
  });
}

/** 用户路径（解除 / 重挂 / 批量）读完锚点后、回写前，该行被硬删 */
async function deleteAnchorAfterUserPathRead(anchorId: string): Promise<void> {
  const chapters = fixture.dataSource.getRepository(ChapterEntity);
  const originalFindOneBy = chapters.findOneBy.bind(chapters);
  vi.spyOn(chapters, 'findOneBy').mockImplementationOnce(async (options) => {
    const chapter = await originalFindOneBy(options as FindOptionsWhere<ChapterEntity> | FindOptionsWhere<ChapterEntity>[]);
    await fixture.dataSource.getRepository(PlotNodeTextAnchorEntity).delete({ id: anchorId });
    return chapter;
  });
}

describe('PlotAnchorLifecycleService · 校验与事件', () => {
  it('段落缺失标 invalid 并写 invalidate 事件；恢复同 pid 自动 active', async () => {
    await setParagraphs(['p1']);
    const anchorId = await createAnchor('p1');

    await setParagraphs(['p2']);
    const invalidated = await service.validateChapter(fixture.authorId, fixture.workId, fixture.chapterId);
    expect(invalidated).toMatchObject({ checked: 1, invalidated: 1, restored: 0 });

    const [invalidItem] = await service.list(fixture.authorId, fixture.workId, { status: 'invalid' });
    expect(invalidItem).toMatchObject({
      id: anchorId,
      node_title: '雨夜',
      chapter_title: expect.any(String),
      status: 'invalid',
      invalid_reason: 'paragraph_missing'
    });
    expect(invalidItem!.invalidated_at).toBeTruthy();
    expect(invalidItem!.last_verified_at).toBeTruthy();
    expect(invalidItem!.verified_chapter_version).toBeGreaterThanOrEqual(0);
    const invalidEvents = await events(anchorId);
    expect(invalidEvents.map((event) => event.action)).toEqual(['invalidate']);
    expect(invalidEvents[0]!.reason).toBe('paragraph_missing');

    await setParagraphs(['p1']);
    const restored = await service.validateChapter(fixture.authorId, fixture.workId, fixture.chapterId);
    expect(restored).toMatchObject({ invalidated: 0, restored: 1 });
    const [activeItem] = await service.list(fixture.authorId, fixture.workId, { status: 'active' });
    expect(activeItem).toMatchObject({ id: anchorId, status: 'active', invalid_reason: null, invalidated_at: null });
    expect((await events(anchorId)).map((event) => event.action)).toEqual(['invalidate', 'validate']);
  });

  it('手工解除保留行与事件，且段落存在也不自动恢复', async () => {
    await setParagraphs(['p1']);
    const anchorId = await createAnchor('p1');

    const detached = await service.detach(fixture.authorId, fixture.workId, anchorId);
    expect(detached.anchor).toMatchObject({ status: 'invalid', invalid_reason: 'manual_detach' });
    expect(detached.event).toMatchObject({ action: 'detach', reason: 'manual_detach', from_pid: 'p1', to_pid: null });

    await service.validateChapter(fixture.authorId, fixture.workId, fixture.chapterId);
    const [item] = await service.list(fixture.authorId, fixture.workId, { status: 'invalid' });
    expect(item!.invalid_reason).toBe('manual_detach');
    expect((await events(anchorId)).map((event) => event.action)).toEqual(['detach']);

    // 幂等：重复解除不再追加事件
    await service.detach(fixture.authorId, fixture.workId, anchorId);
    expect(await events(anchorId)).toHaveLength(1);
  });

  it('章节保存后防抖 2 秒校验（不阻塞保存路径）', async () => {
    await setParagraphs(['p1']);
    const anchorId = await createAnchor('p1');
    await setParagraphs([]);
    service.scheduleChapterValidation(fixture.workId, fixture.chapterId, fixture.authorId);
    expect(await events(anchorId)).toHaveLength(0);
    await new Promise((resolve) => setTimeout(resolve, 2_400));
    expect((await events(anchorId)).map((event) => event.action)).toEqual(['invalidate']);
  }, 10_000);
});

describe('PlotAnchorLifecycleService · 重挂与批量', () => {
  it('重挂到同章新段落写 rebind 事件并回到 active', async () => {
    await setParagraphs(['p1', 'p2']);
    const anchorId = await createAnchor('p1');
    await setParagraphs(['p2']);
    await service.validateChapter(fixture.authorId, fixture.workId, fixture.chapterId);

    const result = await service.rebind(fixture.authorId, fixture.workId, anchorId, {
      paragraph_pid: 'p2',
      excerpt: '段落 p2'
    });
    expect(result.anchor).toMatchObject({ status: 'active', paragraph_pid: 'p2', excerpt: '段落 p2' });
    expect(result.event).toMatchObject({ action: 'rebind', from_pid: 'p1', to_pid: 'p2', reason: 'manual' });
  });

  it('跨章重挂 409、pid 不存在 422、越权 404', async () => {
    await setParagraphs(['p1']);
    const anchorId = await createAnchor('p1');
    const otherChapterId = await addChapter(['p9']);

    await expect(
      service.rebind(fixture.authorId, fixture.workId, anchorId, { paragraph_pid: 'p9', chapter_id: otherChapterId })
    ).rejects.toBeInstanceOf(ConflictException);
    await expect(
      service.rebind(fixture.authorId, fixture.workId, anchorId, { paragraph_pid: 'missing' })
    ).rejects.toBeInstanceOf(UnprocessableEntityException);
    await expect(
      service.detach(fixture.otherAuthorId, fixture.workId, anchorId)
    ).rejects.toBeInstanceOf(NotFoundException);
    await expect(
      service.list(fixture.otherAuthorId, fixture.workId, {})
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('批量重挂与批量解除：不存在的锚点计入 skipped', async () => {
    await setParagraphs(['p1', 'p2', 'p3']);
    const first = await createAnchor('p1');
    // 另一个节点：同段落不冲突，可批量重挂到同一段
    const nodes = fixture.dataSource.getRepository(PlotNodeEntity);
    const secondNode = await nodes.save(
      nodes.create({
        id: randomUUID(),
        tree_id: treeId,
        parent_id: null,
        sibling_order: 1,
        title: '黎明',
        summary: null,
        content: '',
        attributes: {},
        position_x: 1,
        position_y: 0,
        group_id: null,
        origin: 'manual'
      })
    );
    const secondCreated = await anchors.createAnchor(fixture.authorId, fixture.workId, secondNode.id, {
      chapter_id: fixture.chapterId,
      paragraph_pid: 'p2',
      excerpt: '段落 p2'
    });
    const second = secondCreated.anchor.id;

    const rebound = await service.batch(fixture.authorId, fixture.workId, {
      action: 'rebind',
      anchor_ids: [first, second],
      paragraph_pid: 'p3',
      excerpt: '段落 p3'
    });
    expect(rebound).toMatchObject({ updated: 2, skipped: 0 });
    expect(await service.list(fixture.authorId, fixture.workId, {})).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: first, paragraph_pid: 'p3', status: 'active' }),
        expect.objectContaining({ id: second, paragraph_pid: 'p3', status: 'active' })
      ])
    );

    // 同节点抢占已被占用的段落：跳过而不是抛唯一键错误
    await anchors.createAnchor(fixture.authorId, fixture.workId, nodeId, {
      chapter_id: fixture.chapterId,
      paragraph_pid: 'p2',
      excerpt: '段落 p2'
    });
    const duplicate = await service.batch(fixture.authorId, fixture.workId, {
      action: 'rebind',
      anchor_ids: [first],
      paragraph_pid: 'p2',
      excerpt: ''
    });
    expect(duplicate.updated).toBe(0);
    expect(duplicate.skipped).toBe(1);

    const detached = await service.batch(fixture.authorId, fixture.workId, {
      action: 'detach',
      anchor_ids: [first, second, randomUUID()]
    });
    expect(detached).toMatchObject({ updated: 2, skipped: 1 });
    expect(detached.anchor_ids).toHaveLength(2);
    for (const anchorId of [first, second]) {
      const history = await events(anchorId);
      expect(history.map((event) => event.action)).toEqual(['rebind', 'detach']);
    }
  });
});

describe('PlotAnchorLifecycleService · 并发竞态（TS-10）', () => {
  it('校验读到之后锚点被硬删：不复活、不写事件、不计入失效数', async () => {
    await setParagraphs(['p1']);
    const anchorId = await createAnchor('p1');
    await setParagraphs(['p2']);
    await concurrentWriteBetweenValidationReadAndWrite(() =>
      anchors.deleteAnchor(fixture.authorId, fixture.workId, nodeId, anchorId)
    );

    const result = await service.validateChapter(fixture.authorId, fixture.workId, fixture.chapterId);
    expect(result).toMatchObject({ checked: 1, invalidated: 0, restored: 0 });
    expect(await anchorRows(anchorId)).toEqual([]);
    expect(await events(anchorId)).toEqual([]);
  });

  it('读到的 active 锚点在回写前被并发手工解除：保留 manual_detach，不覆盖为 paragraph_missing', async () => {
    await setParagraphs(['p1']);
    const anchorId = await createAnchor('p1');
    await setParagraphs(['p2']);
    await concurrentWriteBetweenValidationReadAndWrite(() => service.detach(fixture.authorId, fixture.workId, anchorId));

    const result = await service.validateChapter(fixture.authorId, fixture.workId, fixture.chapterId);
    expect(result.invalidated).toBe(0);
    const [row] = await anchorRows(anchorId);
    expect(row).toMatchObject({ status: 'invalid', invalid_reason: 'manual_detach' });
    expect((await events(anchorId)).map((event) => event.action)).toEqual(['detach']);
  });

  it('读到的失效锚点在回写前被并发重挂：不改写、不追加 validate 事件', async () => {
    await setParagraphs(['p1', 'p2']);
    const anchorId = await createAnchor('p1');
    await setParagraphs(['p2']);
    await service.validateChapter(fixture.authorId, fixture.workId, fixture.chapterId);
    await setParagraphs(['p1', 'p2']);
    await concurrentWriteBetweenValidationReadAndWrite(() =>
      service.rebind(fixture.authorId, fixture.workId, anchorId, { paragraph_pid: 'p2', excerpt: '段落 p2' })
    );

    const result = await service.validateChapter(fixture.authorId, fixture.workId, fixture.chapterId);
    expect(result.restored).toBe(0);
    const [row] = await anchorRows(anchorId);
    expect(row).toMatchObject({ status: 'active', paragraph_pid: 'p2' });
    expect((await events(anchorId)).map((event) => event.action)).toEqual(['invalidate', 'rebind']);
  });

  it('手工解除在读到锚点后行被删：404 且不追加事件', async () => {
    await setParagraphs(['p1']);
    const anchorId = await createAnchor('p1');
    await deleteAnchorAfterUserPathRead(anchorId);

    await expect(service.detach(fixture.authorId, fixture.workId, anchorId)).rejects.toBeInstanceOf(NotFoundException);
    expect(await anchorRows(anchorId)).toEqual([]);
    expect(await events(anchorId)).toEqual([]);
  });

  it('重挂在读到锚点后行被删：404 且不追加事件', async () => {
    await setParagraphs(['p1', 'p2']);
    const anchorId = await createAnchor('p1');
    await deleteAnchorAfterUserPathRead(anchorId);

    await expect(
      service.rebind(fixture.authorId, fixture.workId, anchorId, { paragraph_pid: 'p2', excerpt: '段落 p2' })
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(await anchorRows(anchorId)).toEqual([]);
    expect(await events(anchorId)).toEqual([]);
  });

  it('批量解除在读到锚点后行被删：计入 skipped 且不追加事件', async () => {
    await setParagraphs(['p1']);
    const anchorId = await createAnchor('p1');
    await deleteAnchorAfterUserPathRead(anchorId);

    const result = await service.batch(fixture.authorId, fixture.workId, { action: 'detach', anchor_ids: [anchorId] });
    expect(result).toMatchObject({ updated: 0, skipped: 1, anchor_ids: [] });
    expect(await anchorRows(anchorId)).toEqual([]);
    expect(await events(anchorId)).toEqual([]);
  });
});
