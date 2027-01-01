import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NotFoundException } from '@nestjs/common';
import { createWritingFixture, destroyWritingFixture, type WritingFixture } from '../../test/writing-fixture';
import { PlotBranchEntity } from '../database/plot-branch.entity';
import { PlotLinkEntity } from '../database/plot-link.entity';
import { PlotNodeTextAnchorEntity } from '../database/plot-node-text-anchor.entity';
import { PlotImportError, validateImportPayload } from './plot-import';
import {
  PlotTreeService,
  type CreateNodeInput,
  type ExportPlotNode,
  type ExportPlotTree
} from './plot-tree.service';

// R-3（A1/A2 服务层补测 · L2 因果链）：main 没有独立因果服务，因果逻辑在 PlotTreeService 的
// createLink / updateLink / getCausalCheckup 与 plot-import.ts 的导入校验里；本文件按 main 口径
// 为这三处补数据库级单测（真实 PostgreSQL）。纯规则 C-01–C-05 由 plot-causal-checkup.test.ts 覆盖，
// HTTP 层与开关门禁由 plot-causal.e2e-spec.ts 覆盖，这里不重复。

let fixture: WritingFixture;
let service: PlotTreeService;
let audit: { record: ReturnType<typeof vi.fn> };

beforeEach(async () => {
  fixture = await createWritingFixture();
  audit = { record: vi.fn() };
  service = new PlotTreeService(fixture.dataSource, audit as never);
  await service.createTree(fixture.authorId, fixture.workId, { title: '因果树' });
});

afterEach(() => destroyWritingFixture(fixture));

interface NodeOptions {
  content?: string;
  attributes?: CreateNodeInput['attributes'];
  branch_id?: string;
}

async function node(title: string, options: NodeOptions = {}) {
  const result = await service.createNode(fixture.authorId, fixture.workId, {
    title,
    content: options.content,
    attributes: options.attributes,
    branch_id: options.branch_id,
    position: { x: 0, y: 0 }
  });
  return result.node;
}

function createCausal(sourceId: string, targetId: string) {
  return service.createLink(fixture.authorId, fixture.workId, {
    source_id: sourceId,
    target_id: targetId,
    type: 'linear',
    causal_type: 'cause'
  });
}

function createPlain(sourceId: string, targetId: string) {
  return service.createLink(fixture.authorId, fixture.workId, {
    source_id: sourceId,
    target_id: targetId,
    type: 'linear'
  });
}

async function treeId(): Promise<string> {
  return (await service.getTree(fixture.authorId, fixture.workId)).tree!.id;
}

async function currentVersion(): Promise<number> {
  return (await service.getTree(fixture.authorId, fixture.workId)).tree!.version;
}

async function allLinks() {
  return (await service.getTree(fixture.authorId, fixture.workId, { branch: 'all' })).links;
}

function linkRepository() {
  return fixture.dataSource.getRepository(PlotLinkEntity);
}

/** 一级分支直接落行并挂载到给定主线节点（与 plot-tree.links-import.test.ts 同一做法） */
async function createBranch(name: string, mountNodeId: string): Promise<string> {
  const repository = fixture.dataSource.getRepository(PlotBranchEntity);
  const branch = await repository.save(
    repository.create({
      id: randomUUID(),
      tree_id: await treeId(),
      parent_branch_id: null,
      parent_node_id: mountNodeId,
      name,
      sort_order: 0
    })
  );
  return branch.id;
}

/** 给节点挂一条 active 正文锚点：体检的落笔判定以锚点为准 */
async function addActiveAnchor(nodeId: string): Promise<void> {
  const repository = fixture.dataSource.getRepository(PlotNodeTextAnchorEntity);
  await repository.save(
    repository.create({
      work_id: fixture.workId,
      tree_id: await treeId(),
      node_id: nodeId,
      chapter_id: fixture.chapterId,
      paragraph_pid: randomUUID(),
      created_by: fixture.authorId
    })
  );
}

function importedNode(id: string, branchId: string | null = null): ExportPlotNode {
  return {
    id,
    parent_id: null,
    sibling_order: 0,
    title: '节点',
    summary: null,
    content: '',
    attributes: {},
    position: { x: 0, y: 0 },
    group_id: null,
    branch_id: branchId,
    origin: 'import'
  };
}

/** 导入校验失败时返回拒绝原因；未抛错则视为用例失败 */
function importReason(payload: ExportPlotTree): string {
  try {
    validateImportPayload(payload);
  } catch (error) {
    if (error instanceof PlotImportError) return error.reason;
    throw error;
  }
  throw new Error('expected validateImportPayload to throw');
}

describe('PlotTreeService · 因果连线', () => {
  it('建连线带因果类型与标签：落库并写审计 plot_link_create', async () => {
    const a = await node('A');
    const b = await node('B');

    const created = await service.createLink(fixture.authorId, fixture.workId, {
      source_id: a.id,
      target_id: b.id,
      type: 'linear',
      causal_type: 'cause',
      label: '导致'
    });

    expect(created.link).toMatchObject({ causal_type: 'cause', label: '导致' });
    expect(await linkRepository().findOneByOrFail({ id: created.link.id })).toMatchObject({ causal_type: 'cause' });
    expect(audit.record).toHaveBeenCalledWith(
      fixture.authorId,
      'plot_link_create',
      'plot_link',
      created.link.id,
      { type: 'linear', causal_type: 'cause' },
      fixture.workId
    );
  });

  it('因果连线允许成环：不做线性环校验（因果环交给体检 C-01）', async () => {
    const a = await node('A');
    const b = await node('B');
    await createCausal(a.id, b.id);

    const back = await createCausal(b.id, a.id);

    expect(back.link.target_id).toBe(a.id);
    expect(await allLinks()).toHaveLength(2);
  });

  it('跨分支因果连线 409 PLOT_CAUSAL_BRANCH_MISMATCH 且不写入、版本不变；同两端的结构连线允许', async () => {
    const root = await node('主线');
    const branchId = await createBranch('支线', root.id);
    const branchNode = await node('支线节点', { branch_id: branchId });
    const before = await currentVersion();

    await expect(createCausal(root.id, branchNode.id)).rejects.toMatchObject({
      response: { code: 'PLOT_CAUSAL_BRANCH_MISMATCH' }
    });
    expect(await allLinks()).toHaveLength(0);
    expect(await currentVersion()).toBe(before);

    // 对照组：不带因果类型的结构连线不受分支限制
    const structural = await createPlain(root.id, branchNode.id);
    expect(structural.link.causal_type).toBeNull();
  });

  it('PATCH 连线：改因果类型与标签、再清空；每次推进版本并写审计 plot_link_update', async () => {
    const a = await node('A');
    const b = await node('B');
    const created = await service.createLink(fixture.authorId, fixture.workId, {
      source_id: a.id,
      target_id: b.id,
      type: 'linear',
      causal_type: 'cause',
      label: '导致'
    });

    const changed = await service.updateLink(fixture.authorId, fixture.workId, created.link.id, {
      causal_type: 'block',
      label: '阻断'
    });
    expect(changed.link).toMatchObject({ causal_type: 'block', label: '阻断' });
    expect(changed.version).toBe(created.version + 1);
    expect(audit.record).toHaveBeenCalledWith(
      fixture.authorId,
      'plot_link_update',
      'plot_link',
      created.link.id,
      { causal_type: 'block' },
      fixture.workId
    );

    const cleared = await service.updateLink(fixture.authorId, fixture.workId, created.link.id, {
      causal_type: null
    });
    expect(cleared.link).toMatchObject({ causal_type: null, label: '阻断' });
    expect(cleared.version).toBe(created.version + 2);
    expect(await linkRepository().findOneByOrFail({ id: created.link.id })).toMatchObject({ causal_type: null });
  });

  it('PATCH 跨分支结构连线为因果类型 409，连线保持原值、版本不变', async () => {
    const root = await node('主线');
    const branchId = await createBranch('支线', root.id);
    const branchNode = await node('支线节点', { branch_id: branchId });
    const created = await createPlain(root.id, branchNode.id);
    const before = await currentVersion();

    await expect(
      service.updateLink(fixture.authorId, fixture.workId, created.link.id, { causal_type: 'cause' })
    ).rejects.toMatchObject({ response: { code: 'PLOT_CAUSAL_BRANCH_MISMATCH' } });

    expect(await linkRepository().findOneByOrFail({ id: created.link.id })).toMatchObject({ causal_type: null });
    expect(await currentVersion()).toBe(before);
  });

  it('PATCH 不存在的连线 404；expected_version 过期 409 PLOT_VERSION_CONFLICT 且不改动连线', async () => {
    const a = await node('A');
    const b = await node('B');
    const created = await createCausal(a.id, b.id);

    await expect(
      service.updateLink(fixture.authorId, fixture.workId, randomUUID(), { causal_type: 'block' })
    ).rejects.toBeInstanceOf(NotFoundException);

    await expect(
      service.updateLink(fixture.authorId, fixture.workId, created.link.id, {
        causal_type: 'block',
        expected_version: created.version + 5
      })
    ).rejects.toMatchObject({
      response: { code: 'PLOT_VERSION_CONFLICT', current_version: created.version }
    });
    expect(await linkRepository().findOneByOrFail({ id: created.link.id })).toMatchObject({ causal_type: 'cause' });
  });

  it('跨作者访问一律 404：建连线 / 改连线 / 体检', async () => {
    const a = await node('A');
    const b = await node('B');
    const created = await createPlain(a.id, b.id);
    const other = fixture.otherAuthorId;

    await expect(
      service.createLink(other, fixture.workId, { source_id: a.id, target_id: b.id, type: 'linear', causal_type: 'cause' })
    ).rejects.toBeInstanceOf(NotFoundException);
    await expect(
      service.updateLink(other, fixture.workId, created.link.id, { causal_type: 'cause' })
    ).rejects.toBeInstanceOf(NotFoundException);
    await expect(service.getCausalCheckup(other, fixture.workId)).rejects.toBeInstanceOf(NotFoundException);
  });
});

describe('PlotTreeService · 因果体检数据装配', () => {
  it('落笔判定以 active 锚点为准，正文推断出的 C-04 带 inferred；体检只读不改版本', async () => {
    const anchored = await node('已锚定', { content: '', attributes: { causal_role: 'cause' } });
    const anchoredTarget = await node('结果一', { content: '结果正文' });
    const unwritten = await node('未落笔', { content: '' });
    const unwrittenTarget = await node('结果二', { content: '结果二正文' });
    await addActiveAnchor(anchored.id);
    const anchoredLink = await createCausal(anchored.id, anchoredTarget.id);
    const unwrittenLink = await createCausal(unwritten.id, unwrittenTarget.id);
    const before = await currentVersion();

    const response = await service.getCausalCheckup(fixture.authorId, fixture.workId);

    expect(await currentVersion()).toBe(before);
    expect(response.groups).toHaveLength(1);
    const issues = response.groups[0]!.issues;
    expect(issues.filter((issue) => issue.code === 'C-04').map((issue) => issue.link_id)).toEqual([unwrittenLink.link.id]);
    expect(issues.find((issue) => issue.link_id === unwrittenLink.link.id)).toMatchObject({
      code: 'C-04',
      severity: 'warning',
      node_id: unwritten.id,
      branch_id: null,
      inferred: true
    });
    expect(issues.some((issue) => issue.link_id === anchoredLink.link.id)).toBe(false);
    expect(response.summary).toEqual({ total: 1, errors: 0, warnings: 1, infos: 0 });
  });

  it('未指定分支时主线在前、覆盖全部分支；指定 branch_id 只检查该分支；未知分支 404', async () => {
    const root = await node('主线');
    const branchId = await createBranch('支线', root.id);
    const mainCause = await node('主线因', { content: '' });
    const mainEffect = await node('主线果', { content: '主线结果' });
    await createCausal(mainCause.id, mainEffect.id);
    const branchCause = await node('支线因', { branch_id: branchId, content: '' });
    const branchEffect = await node('支线果', { branch_id: branchId, content: '支线结果' });
    const branchLink = await createCausal(branchCause.id, branchEffect.id);

    const all = await service.getCausalCheckup(fixture.authorId, fixture.workId);
    expect(all.groups.map((group) => group.branch_id)).toEqual([null, branchId]);
    expect(all.summary).toEqual({ total: 2, errors: 0, warnings: 2, infos: 0 });

    const scoped = await service.getCausalCheckup(fixture.authorId, fixture.workId, branchId);
    expect(scoped.groups).toHaveLength(1);
    expect(scoped.groups[0]).toMatchObject({ branch_id: branchId });
    expect(scoped.groups[0]!.issues.map((issue) => issue.link_id)).toEqual([branchLink.link.id]);
    expect(scoped.summary).toEqual({ total: 1, errors: 0, warnings: 1, infos: 0 });

    await expect(
      service.getCausalCheckup(fixture.authorId, fixture.workId, randomUUID())
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('仓库里遗留的跨分支因果连线在体检中被防御性跳过', async () => {
    const root = await node('主线', { content: '' });
    const branchId = await createBranch('支线', root.id);
    const branchEffect = await node('支线果', { branch_id: branchId, content: '支线结果' });
    // 建连线接口会拒绝跨分支因果（见上一组用例），这里直接落行模拟历史数据
    const stray = await linkRepository().save(
      linkRepository().create({
        id: randomUUID(),
        tree_id: await treeId(),
        source_id: root.id,
        target_id: branchEffect.id,
        type: 'linear',
        causal_type: 'cause',
        label: null
      })
    );

    const response = await service.getCausalCheckup(fixture.authorId, fixture.workId);

    expect(response.groups.flatMap((group) => group.issues).filter((issue) => issue.link_id === stray.id)).toEqual([]);
    expect(response.summary.total).toBe(0);
  });
});

describe('PlotTreeService · 因果连线导入导出', () => {
  it('导出 v3 保留 causal_type 与标签，导入后仍保留（G-08 服务层往返）', async () => {
    const a = await node('A');
    const b = await node('B');
    await service.createLink(fixture.authorId, fixture.workId, {
      source_id: a.id,
      target_id: b.id,
      type: 'linear',
      causal_type: 'precondition',
      label: '前提'
    });

    const exported = await service.exportTree(fixture.authorId, fixture.workId);
    expect(exported.schema_version).toBe(3);
    expect(exported.links).toHaveLength(1);
    expect(exported.links[0]).toMatchObject({ causal_type: 'precondition', label: '前提' });

    const imported = await service.importTree(fixture.authorId, fixture.workId, exported);
    expect(imported.links).toHaveLength(1);
    expect(imported.links[0]).toMatchObject({ causal_type: 'precondition', label: '前提' });
    expect(await allLinks()).toHaveLength(1);
  });

  it('导入拒绝跨分支因果连线：422 PLOT_IMPORT_INVALID / causal_branch_mismatch，且不触碰现有树', async () => {
    const a = await node('A');
    const b = await node('B');
    await createCausal(a.id, b.id);
    const before = await service.getTree(fixture.authorId, fixture.workId);

    const mainId = randomUUID();
    const branchId = randomUUID();
    const branchNodeId = randomUUID();
    const payload: ExportPlotTree = {
      schema_version: 3,
      exported_at: new Date().toISOString(),
      tree: { title: '跨分支因果' },
      nodes: [importedNode(mainId), importedNode(branchNodeId, branchId)],
      branches: [{ id: branchId, parent_branch_id: null, parent_node_id: mainId, name: '支线', sort_order: 0 }],
      links: [{ source_id: mainId, target_id: branchNodeId, type: 'linear', causal_type: 'cause' }],
      groups: []
    };
    expect(importReason(payload)).toBe('causal_branch_mismatch');

    await expect(service.importTree(fixture.authorId, fixture.workId, payload)).rejects.toMatchObject({
      response: { code: 'PLOT_IMPORT_INVALID', reason: 'causal_branch_mismatch' }
    });

    const after = await service.getTree(fixture.authorId, fixture.workId);
    expect(after.tree?.version).toBe(before.tree?.version);
    expect(after.links).toEqual(before.links);
  });

  it('导入校验只对无因果类型的线性连线查环：带因果类型的对向连线可导入', async () => {
    const a = randomUUID();
    const b = randomUUID();
    const causalCycle: ExportPlotTree = {
      schema_version: 3,
      exported_at: new Date().toISOString(),
      tree: { title: '因果环' },
      nodes: [importedNode(a), importedNode(b)],
      links: [
        { source_id: a, target_id: b, type: 'linear', causal_type: 'cause' },
        { source_id: b, target_id: a, type: 'linear', causal_type: 'cause' }
      ],
      groups: []
    };
    expect(validateImportPayload(causalCycle).links).toHaveLength(2);

    // 对照组：同样的对向连线不带因果类型即视为线性环
    expect(
      importReason({
        ...causalCycle,
        links: [
          { source_id: a, target_id: b, type: 'linear' },
          { source_id: b, target_id: a, type: 'linear' }
        ]
      })
    ).toBe('link_cycle');

    const imported = await service.importTree(fixture.authorId, fixture.workId, causalCycle);
    expect(imported.links.map((link) => link.causal_type).sort()).toEqual(['cause', 'cause']);
  });
});
