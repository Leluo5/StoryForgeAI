import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ConflictException, NotFoundException } from '@nestjs/common';
import { createWritingFixture, destroyWritingFixture, type WritingFixture } from '../../test/writing-fixture';
import { ChapterEntity } from '../database/chapter.entity';
import { PlotBranchEntity } from '../database/plot-branch.entity';
import { PlotLinkEntity } from '../database/plot-link.entity';
import { PlotNodeTextAnchorEntity } from '../database/plot-node-text-anchor.entity';
import { PlotNodeEntity } from '../database/plot-node.entity';
import { PlotTreeEntity } from '../database/plot-tree.entity';
import { PlotAnchorService } from './plot-anchor.service';
import { PlotHealthService } from './plot-health.service';
import { PLOT_NODE_STATUS_VALUES } from './plot-node-status';

let fixture: WritingFixture;
let service: PlotHealthService;
let anchors: PlotAnchorService;
const audit = { record: async () => undefined };

beforeEach(async () => {
  fixture = await createWritingFixture();
  service = new PlotHealthService(fixture.dataSource, audit as never);
  anchors = new PlotAnchorService(fixture.dataSource, audit as never, service);
});

afterEach(async () => {
  // created_by 为 authors 外键（非级联），先清锚点再删作者
  await fixture.dataSource.getRepository(PlotNodeTextAnchorEntity).delete({ work_id: fixture.workId });
  await destroyWritingFixture(fixture);
});

interface SeedNode {
  id: string;
  parent_id: string | null;
  branch_id: string | null;
}

async function seedTree(nodes: Array<{ id: string; parent_id?: string | null; branch_id?: string | null }> = []): Promise<{
  treeId: string;
  nodes: SeedNode[];
}> {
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
  const repository = fixture.dataSource.getRepository(PlotNodeEntity);
  const saved: SeedNode[] = [];
  for (const node of nodes) {
    const entity = await repository.save(
      repository.create({
        id: node.id,
        tree_id: tree.id,
        parent_id: node.parent_id ?? null,
        branch_id: node.branch_id ?? null,
        sibling_order: 0,
        title: `节点 ${node.id}`,
        summary: null,
        content: '',
        attributes: {},
        position_x: 0,
        position_y: 0,
        group_id: null,
        origin: 'manual'
      })
    );
    saved.push({ id: entity.id, parent_id: entity.parent_id, branch_id: entity.branch_id });
  }
  return { treeId: tree.id, nodes: saved };
}

async function seedLink(treeId: string, sourceId: string, targetId: string): Promise<void> {
  const repository = fixture.dataSource.getRepository(PlotLinkEntity);
  await repository.save(
    repository.create({
      id: randomUUID(),
      tree_id: treeId,
      source_id: sourceId,
      target_id: targetId,
      type: 'linear',
      label: null
    })
  );
}

async function seedAnchor(
  treeId: string,
  nodeId: string,
  chapterId: string,
  status: 'active' | 'invalid' = 'active'
): Promise<void> {
  const repository = fixture.dataSource.getRepository(PlotNodeTextAnchorEntity);
  await repository.save(
    repository.create({
      id: randomUUID(),
      work_id: fixture.workId,
      tree_id: treeId,
      node_id: nodeId,
      chapter_id: chapterId,
      paragraph_pid: randomUUID(),
      excerpt: '',
      status,
      invalid_reason: status === 'invalid' ? 'paragraph_missing' : null,
      created_by: fixture.authorId
    })
  );
}

async function addChapter(position: number): Promise<string> {
  const repository = fixture.dataSource.getRepository(ChapterEntity);
  const first = await repository.findOneByOrFail({ id: fixture.chapterId });
  const chapter = await repository.save(
    repository.create({
      id: randomUUID(),
      work_id: fixture.workId,
      volume_id: first.volume_id,
      title: `第 ${position + 1} 章`,
      position,
      document: { type: 'doc', content: [] } as never,
      version: 1,
      content_hash: '0'.repeat(64)
    })
  );
  return chapter.id;
}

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

describe('PlotHealthService · 体检只读', () => {
  it('无剧情树返回空清单，不创建任何数据', async () => {
    const result = await service.getHealth(fixture.authorId, fixture.workId);
    expect(result).toMatchObject({ tree_id: null, cached: false, issues: [], summary: { total: 0 } });
  });

  it('报告孤立节点，且体检不推进树版本、不写数据', async () => {
    const root = randomUUID();
    const { treeId } = await seedTree([
      { id: root },
      { id: randomUUID(), parent_id: root },
      { id: randomUUID() }
    ]);
    // 第三个节点保持孤立：无父子、无连线
    const result = await service.getHealth(fixture.authorId, fixture.workId);
    expect(result.tree_id).toBe(treeId);
    expect(result.issues.map((issue) => issue.type)).toEqual(['isolated_node']);
    expect(result.summary).toEqual({ total: 1, errors: 0, warnings: 1, infos: 0 });

    const tree = await fixture.dataSource.getRepository(PlotTreeEntity).findOneByOrFail({ id: treeId });
    expect(tree.version).toBe(1);
    const nodeCount = await fixture.dataSource.getRepository(PlotNodeEntity).countBy({ tree_id: treeId });
    expect(nodeCount).toBe(3);
  });

  it('按真实章序报告时间倒挂', async () => {
    const second = randomUUID();
    const first = randomUUID();
    // 父节点先插入以满足 parent_id 外键
    const { treeId } = await seedTree([{ id: second }, { id: first, parent_id: second }]);
    // 前置节点挂第二章，后续节点挂第一章 → 时间倒挂
    await seedAnchor(treeId, first, await addChapter(1));
    await seedAnchor(treeId, second, fixture.chapterId);
    await seedLink(treeId, first, second);

    const result = await service.getHealth(fixture.authorId, fixture.workId);
    const inversion = result.issues.find((issue) => issue.type === 'time_inversion');
    expect(inversion).toMatchObject({ severity: 'error', node_id: first });
  });

  it('报告分支未闭合', async () => {
    const root = randomUUID();
    const leaf = randomUUID();
    const branchId = randomUUID();
    const { treeId } = await seedTree([{ id: root }]);
    // branch_id 外键要求先建分支；分支挂载点外键要求先建根节点
    const branches = fixture.dataSource.getRepository(PlotBranchEntity);
    await branches.save(
      branches.create({
        id: branchId,
        tree_id: treeId,
        parent_branch_id: null,
        parent_node_id: root,
        name: '支线一',
        sort_order: 0
      })
    );
    const nodes = fixture.dataSource.getRepository(PlotNodeEntity);
    await nodes.save(
      nodes.create({
        id: leaf,
        tree_id: treeId,
        parent_id: root,
        branch_id: branchId,
        sibling_order: 0,
        title: '支线末端',
        summary: null,
        content: '',
        attributes: {},
        position_x: 0,
        position_y: 0,
        group_id: null,
        origin: 'manual'
      })
    );

    const result = await service.getHealth(fixture.authorId, fixture.workId);
    expect(result.issues.map((issue) => issue.type)).toContain('branch_unclosed');
  });

  it('归属校验：他人作品 404', async () => {
    await seedTree([{ id: randomUUID() }]);
    await expect(service.getHealth(fixture.otherAuthorId, fixture.workId)).rejects.toBeInstanceOf(NotFoundException);
  });
});

describe('PlotHealthService · 落笔状态推导与手改', () => {
  it('锚点建立→已落笔，删除→未落笔；手改状态不被推导覆盖', async () => {
    const nodeId = randomUUID();
    const { treeId } = await seedTree([{ id: nodeId }]);
    await setParagraphs(['p1']);

    const created = await anchors.createAnchor(fixture.authorId, fixture.workId, nodeId, {
      chapter_id: fixture.chapterId,
      paragraph_pid: 'p1',
      excerpt: '段落 p1'
    });
    let node = await fixture.dataSource.getRepository(PlotNodeEntity).findOneByOrFail({ id: nodeId });
    expect(node.derived_status).toBe('written');

    const manual = await service.updateNodeStatus(fixture.authorId, fixture.workId, nodeId, { status: 'finalized' });
    expect(manual.status).toMatchObject({
      node_id: nodeId,
      status: 'finalized',
      derived_status: 'written',
      manual_status: 'finalized',
      source: 'manual'
    });
    expect(manual.node.status).toBe('finalized');
    expect(manual.version).toBe(1);

    // 删除锚点：推导回到未落笔，但手改优先
    await anchors.deleteAnchor(fixture.authorId, fixture.workId, nodeId, created.anchor.id);
    node = await fixture.dataSource.getRepository(PlotNodeEntity).findOneByOrFail({ id: nodeId });
    expect(node.derived_status).toBe('unwritten');
    expect(node.manual_status).toBe('finalized');
    expect(node.status_source).toBe('manual');

    // 清除手改后回到推导
    const reset = await service.updateNodeStatus(fixture.authorId, fixture.workId, nodeId, { status: null });
    expect(reset.status).toMatchObject({ status: 'unwritten', manual_status: null, source: 'derived' });
    expect(PLOT_NODE_STATUS_VALUES).toContain(reset.node.status);
  });

  it('失效锚点使节点状态为「在写」', async () => {
    const nodeId = randomUUID();
    const { treeId } = await seedTree([{ id: nodeId }]);
    await seedAnchor(treeId, nodeId, fixture.chapterId, 'active');
    await seedAnchor(treeId, nodeId, fixture.chapterId, 'invalid');
    await service.recomputeDerivedStatus(fixture.dataSource.manager, fixture.workId, [nodeId]);
    const node = await fixture.dataSource.getRepository(PlotNodeEntity).findOneByOrFail({ id: nodeId });
    expect(node.derived_status).toBe('writing');
  });

  it('版本冲突 409，节点不存在 404', async () => {
    const nodeId = randomUUID();
    await seedTree([{ id: nodeId }]);
    await expect(
      service.updateNodeStatus(fixture.authorId, fixture.workId, nodeId, { status: 'written', expected_version: 9 })
    ).rejects.toBeInstanceOf(ConflictException);
    await expect(
      service.updateNodeStatus(fixture.authorId, fixture.workId, randomUUID(), { status: 'written' })
    ).rejects.toBeInstanceOf(NotFoundException);
  });
});

describe('PlotHealthService · 500 节点缓存', () => {
  it('≥500 节点命中 5 分钟缓存，refresh 强制重算', async () => {
    const { treeId } = await seedTree([]);
    const rows = Array.from({ length: 500 }, (_, index) => ({
      id: randomUUID(),
      tree_id: treeId,
      parent_id: null,
      branch_id: null,
      sibling_order: index,
      title: `节点 ${index}`,
      summary: null,
      content: '',
      attributes: {},
      position_x: 0,
      position_y: 0,
      group_id: null,
      origin: 'manual'
    }));
    for (let index = 0; index < rows.length; index += 100) {
      await fixture.dataSource
        .createQueryBuilder()
        .insert()
        .into(PlotNodeEntity)
        .values(rows.slice(index, index + 100))
        .execute();
    }

    const startedAt = performance.now();
    const first = await service.getHealth(fixture.authorId, fixture.workId);
    // 验收：500 节点体检 P95 < 500ms（单次计算远低于阈值）
    expect(performance.now() - startedAt).toBeLessThan(500);
    expect(first.cached).toBe(false);
    const second = await service.getHealth(fixture.authorId, fixture.workId);
    expect(second.cached).toBe(true);
    expect(second.generated_at).toBe(first.generated_at);

    const refreshed = await service.getHealth(fixture.authorId, fixture.workId, true);
    expect(refreshed.cached).toBe(false);

    // 手改状态后缓存立即失效
    const nodeId = rows[0]!.id;
    await service.updateNodeStatus(fixture.authorId, fixture.workId, nodeId, { status: 'written' });
    const afterManual = await service.getHealth(fixture.authorId, fixture.workId);
    expect(afterManual.cached).toBe(false);
  });
});
