import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createWritingFixture, destroyWritingFixture, type WritingFixture } from '../../test/writing-fixture';
import { PlotVersionEntity } from '../database/plot-version.entity';
import { PlotTreeService, type ExportPlotTree } from './plot-tree.service';
import { PlotVersionService } from './plot-version.service';

let fixture: WritingFixture;
let treeService: PlotTreeService;
let service: PlotVersionService;

function buildServices(): void {
  const audit = { record: vi.fn(async () => ({ id: randomUUID() })) };
  service = new PlotVersionService(fixture.dataSource, audit as never);
  treeService = new PlotTreeService(fixture.dataSource, audit as never, undefined, service);
}

beforeEach(async () => {
  fixture = await createWritingFixture();
  buildServices();
});

afterEach(() => destroyWritingFixture(fixture));

async function createTreeAndNodes(titles: string[]) {
  const tree = await treeService.createTree(fixture.authorId, fixture.workId, { title: '主线剧情' });
  for (const title of titles) {
    await treeService.createNode(fixture.authorId, fixture.workId, { title, position: { x: 0, y: 0 } });
  }
  return tree;
}

describe('PlotVersionService · 手动建版与列表', () => {
  it('首个版本号为 1，与空快照比较全部计新增', async () => {
    await createTreeAndNodes(['开端', '发展']);
    const version = await service.createVersion(fixture.authorId, fixture.workId, '第一章');
    expect(version.version_no).toBe(1);
    expect(version.parent_version_no).toBeNull();
    expect(version.change_type).toBe('manual');
    expect(version.note).toBe('第一章');
    expect(version.diff_summary).toMatchObject({ added_nodes: 2, removed_nodes: 0 });
  });

  it('第二个版本号递增且父版本指向上一版，摘要只算增量', async () => {
    await createTreeAndNodes(['开端']);
    await service.createVersion(fixture.authorId, fixture.workId, 'v1');
    await treeService.createNode(fixture.authorId, fixture.workId, { title: '新增', position: { x: 10, y: 10 } });
    const second = await service.createVersion(fixture.authorId, fixture.workId, 'v2');
    expect(second.version_no).toBe(2);
    expect(second.parent_version_no).toBe(1);
    expect(second.diff_summary).toMatchObject({ added_nodes: 1, removed_nodes: 0, modified_nodes: 0 });
  });

  it('列表按版本号倒序且不返回 snapshot', async () => {
    await createTreeAndNodes(['开端']);
    await service.createVersion(fixture.authorId, fixture.workId, 'v1');
    await service.createVersion(fixture.authorId, fixture.workId, 'v2');
    const versions = await service.listVersions(fixture.authorId, fixture.workId);
    expect(versions.map((version) => version.version_no)).toEqual([2, 1]);
    expect(versions[0]).not.toHaveProperty('snapshot');
  });

  it('并发建版时版本号不重号', async () => {
    await createTreeAndNodes(['开端']);
    const results = await Promise.all([
      service.createVersion(fixture.authorId, fixture.workId, 'a'),
      service.createVersion(fixture.authorId, fixture.workId, 'b'),
      service.createVersion(fixture.authorId, fixture.workId, 'c')
    ]);
    expect(results.map((version) => version.version_no).sort((a, b) => a - b)).toEqual([1, 2, 3]);
  });
});

describe('PlotVersionService · 版本对比', () => {
  it('与当前结构对比：base 为版本快照，新增节点计入 added', async () => {
    await createTreeAndNodes(['开端']);
    const first = await service.createVersion(fixture.authorId, fixture.workId, 'v1');
    const added = await treeService.createNode(fixture.authorId, fixture.workId, {
      title: '版本后的新增',
      position: { x: 100, y: 0 }
    });

    const diff = await service.diffVersion(fixture.authorId, fixture.workId, first.version_no);
    expect(diff.base_version_no).toBe(1);
    expect(diff.added_nodes.map((node) => node.id)).toEqual([added.node.id]);
  });

  it('与其他版本对比：正向新增、反向删除', async () => {
    await createTreeAndNodes(['开端']);
    const v1 = await service.createVersion(fixture.authorId, fixture.workId, 'v1');
    const added = await treeService.createNode(fixture.authorId, fixture.workId, {
      title: '第二版新增',
      position: { x: 100, y: 0 }
    });
    const v2 = await service.createVersion(fixture.authorId, fixture.workId, 'v2');

    const forward = await service.diffVersion(
      fixture.authorId,
      fixture.workId,
      v1.version_no,
      String(v2.version_no)
    );
    expect(forward.target_version_no).toBe(2);
    expect(forward.added_nodes.map((node) => node.id)).toEqual([added.node.id]);

    const backward = await service.diffVersion(
      fixture.authorId,
      fixture.workId,
      v2.version_no,
      String(v1.version_no)
    );
    expect(backward.removed_nodes.map((node) => node.id)).toEqual([added.node.id]);
  });

  it('未知版本返回 404', async () => {
    await createTreeAndNodes(['开端']);
    await expect(
      service.diffVersion(fixture.authorId, fixture.workId, 99)
    ).rejects.toMatchObject({ status: 404 });
  });
});

describe('PlotVersionService · 导入自动存版', () => {
  it('导入提交后写入 auto 版本并标注来源', async () => {
    await createTreeAndNodes(['开端', '发展']);
    const treeId = (await treeService.getTree(fixture.authorId, fixture.workId)).tree!.id;
    const exported: ExportPlotTree = await treeService.exportTree(fixture.authorId, fixture.workId);
    await treeService.importTree(fixture.authorId, fixture.workId, {
      ...exported,
      tree: { title: '导入后的树' }
    });

    const rows = await fixture.dataSource
      .getRepository(PlotVersionEntity)
      .find({ where: { tree_id: treeId } });
    expect(rows).toHaveLength(1);
    expect(rows[0]!.change_type).toBe('auto');
    expect(rows[0]!.note).toBe('导入');
    const snapshot = rows[0]!.snapshot as { nodes: unknown[]; tree: { title: string } };
    expect(snapshot.nodes).toHaveLength(2);
    expect(snapshot.tree.title).toBe('导入后的树');
  });
});
