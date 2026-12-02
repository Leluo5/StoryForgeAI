import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { NotFoundException, UnprocessableEntityException } from '@nestjs/common';
import { createWritingFixture, destroyWritingFixture, type WritingFixture } from '../../test/writing-fixture';
import { ChapterEntity } from '../database/chapter.entity';
import { PlotNodeTextAnchorEntity } from '../database/plot-node-text-anchor.entity';
import { PlotNodeEntity } from '../database/plot-node.entity';
import { PlotTreeEntity } from '../database/plot-tree.entity';
import { PlotAnchorService, PLOT_ANCHOR_MAX } from './plot-anchor.service';

let fixture: WritingFixture;
let service: PlotAnchorService;

beforeEach(async () => {
  fixture = await createWritingFixture();
  service = new PlotAnchorService(fixture.dataSource, { record: async () => undefined } as never);
});

afterEach(async () => {
  // created_by 为 authors 外键（非级联），先清锚点再删作者
  await fixture.dataSource.getRepository(PlotNodeTextAnchorEntity).delete({ work_id: fixture.workId });
  await destroyWritingFixture(fixture);
});

async function seed(): Promise<{ treeId: string; nodeId: string; secondNodeId: string }> {
  const trees = fixture.dataSource.getRepository(PlotTreeEntity);
  const tree = await trees.save(
    trees.create({
      id: randomUUID(),
      work_id: fixture.workId,
      title: '主线',
      source: 'manual',
      schema_version: 2,
      version: 1
    })
  );
  const nodes = fixture.dataSource.getRepository(PlotNodeEntity);
  const make = async (title: string) =>
    nodes.save(
      nodes.create({
        id: randomUUID(),
        tree_id: tree.id,
        parent_id: null,
        sibling_order: 0,
        title,
        summary: null,
        content: '',
        attributes: {},
        position_x: 0,
        position_y: 0,
        group_id: null,
        origin: 'manual'
      })
    );
  const first = await make('雨夜');
  const second = await make('黎明');
  return { treeId: tree.id, nodeId: first.id, secondNodeId: second.id };
}

async function setParagraphs(pids: string[]): Promise<void> {
  const document = {
    type: 'doc',
    content: pids.map((pid) => ({
      type: 'paragraph',
      attrs: { pid },
      content: [{ type: 'text', text: `段落 ${pid}` }]
    }))
  };
  await fixture.dataSource
    .getRepository(ChapterEntity)
    .update({ id: fixture.chapterId }, { document: document as never });
}

describe('PlotAnchorService · 建立与幂等', () => {
  it('校验 pid 存在，重复关联返回既有行', async () => {
    const { nodeId } = await seed();
    await setParagraphs(['p1', 'p2']);

    const first = await service.createAnchor(fixture.authorId, fixture.workId, nodeId, {
      chapter_id: fixture.chapterId,
      paragraph_pid: 'p1',
      excerpt: '段落 p1'
    });
    expect(first.created).toBe(true);
    expect(first.anchor).toMatchObject({ status: 'active', invalid_reason: null });

    const repeat = await service.createAnchor(fixture.authorId, fixture.workId, nodeId, {
      chapter_id: fixture.chapterId,
      paragraph_pid: 'p1',
      excerpt: '段落 p1'
    });
    expect(repeat.created).toBe(false);
    expect(repeat.anchor.id).toBe(first.anchor.id);
  });

  it('pid 不存在返回 422，跨作品节点返回 404', async () => {
    const { nodeId } = await seed();
    await setParagraphs(['p1']);
    await expect(
      service.createAnchor(fixture.authorId, fixture.workId, nodeId, {
        chapter_id: fixture.chapterId,
        paragraph_pid: 'missing',
        excerpt: ''
      })
    ).rejects.toBeInstanceOf(UnprocessableEntityException);

    await expect(
      service.createAnchor(fixture.authorId, fixture.workId, randomUUID(), {
        chapter_id: fixture.chapterId,
        paragraph_pid: 'p1',
        excerpt: ''
      })
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('单节点超过上限返回 422', async () => {
    const { treeId, nodeId } = await seed();
    await setParagraphs(['p-new']);
    const repository = fixture.dataSource.getRepository(PlotNodeTextAnchorEntity);
    const rows = Array.from({ length: PLOT_ANCHOR_MAX }, (_, index) =>
      repository.create({
        id: randomUUID(),
        work_id: fixture.workId,
        tree_id: treeId,
        node_id: nodeId,
        chapter_id: fixture.chapterId,
        paragraph_pid: `bulk-${index}`,
        excerpt: '',
        status: 'active',
        invalid_reason: null,
        created_by: fixture.authorId
      })
    );
    await repository.save(rows);

    await expect(
      service.createAnchor(fixture.authorId, fixture.workId, nodeId, {
        chapter_id: fixture.chapterId,
        paragraph_pid: 'p-new',
        excerpt: ''
      })
    ).rejects.toBeInstanceOf(UnprocessableEntityException);
  });
});

describe('PlotAnchorService · 惰性校验与删除', () => {
  it('段落被删后重新校验标 invalid(paragraph_missing)', async () => {
    const { nodeId } = await seed();
    await setParagraphs(['p1']);
    const created = await service.createAnchor(fixture.authorId, fixture.workId, nodeId, {
      chapter_id: fixture.chapterId,
      paragraph_pid: 'p1',
      excerpt: '段落 p1'
    });
    expect(created.anchor.status).toBe('active');

    await setParagraphs(['p2']);
    const validated = await service.validateAnchors(fixture.authorId, fixture.workId, nodeId);
    expect(validated[0]).toMatchObject({ status: 'invalid', invalid_reason: 'paragraph_missing' });

    const listed = await service.listAnchors(fixture.authorId, fixture.workId, nodeId);
    expect(listed[0]).toMatchObject({ status: 'invalid', invalid_reason: 'paragraph_missing' });
  });

  it('解除关联后不再返回', async () => {
    const { nodeId } = await seed();
    await setParagraphs(['p1']);
    const created = await service.createAnchor(fixture.authorId, fixture.workId, nodeId, {
      chapter_id: fixture.chapterId,
      paragraph_pid: 'p1',
      excerpt: ''
    });
    await service.deleteAnchor(fixture.authorId, fixture.workId, nodeId, created.anchor.id);
    expect(await service.listAnchors(fixture.authorId, fixture.workId, nodeId)).toEqual([]);
    await expect(
      service.deleteAnchor(fixture.authorId, fixture.workId, nodeId, created.anchor.id)
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('反查同段落被多个节点引用', async () => {
    const { nodeId, secondNodeId } = await seed();
    await setParagraphs(['p1']);
    await service.createAnchor(fixture.authorId, fixture.workId, nodeId, {
      chapter_id: fixture.chapterId,
      paragraph_pid: 'p1',
      excerpt: '段落 p1'
    });
    await service.createAnchor(fixture.authorId, fixture.workId, secondNodeId, {
      chapter_id: fixture.chapterId,
      paragraph_pid: 'p1',
      excerpt: '段落 p1'
    });

    const refs = await service.listChapterRefs(fixture.authorId, fixture.workId, fixture.chapterId);
    expect(refs.refs).toHaveLength(1);
    expect(refs.refs[0]!.paragraph_pid).toBe('p1');
    expect(refs.refs[0]!.nodes.map((node) => node.node_id).sort()).toEqual([nodeId, secondNodeId].sort());
  });
});
