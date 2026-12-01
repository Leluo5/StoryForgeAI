import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ConflictException, NotFoundException, UnprocessableEntityException } from '@nestjs/common';
import { createWritingFixture, destroyWritingFixture, type WritingFixture } from '../../test/writing-fixture';
import { PlotBranchEntity } from '../database/plot-branch.entity';
import { PlotBranchService } from './plot-branch.service';
import { PlotTreeService } from './plot-tree.service';

let fixture: WritingFixture;
let treeService: PlotTreeService;
let service: PlotBranchService;

beforeEach(async () => {
  fixture = await createWritingFixture();
  const audit = { record: vi.fn() } as never;
  treeService = new PlotTreeService(fixture.dataSource, audit);
  service = new PlotBranchService(fixture.dataSource, audit, treeService);
});

afterEach(() => destroyWritingFixture(fixture));

async function createTree() {
  return treeService.createTree(fixture.authorId, fixture.workId, { title: '主线' });
}

async function createMainNode(title = '主线节点') {
  const created = await treeService.createNode(fixture.authorId, fixture.workId, {
    title,
    position: { x: 0, y: 0 }
  });
  return created.node;
}

async function createBranchNode(branchId: string, title = '分支节点') {
  const created = await treeService.createNode(fixture.authorId, fixture.workId, {
    title,
    branch_id: branchId,
    position: { x: 0, y: 0 }
  });
  return created.node;
}

async function reject(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
    throw new Error('expected rejection');
  } catch (error) {
    return error;
  }
}

function codeOf(error: unknown): string | undefined {
  const response = (error as { getResponse?: () => unknown }).getResponse?.();
  return response && typeof response === 'object' ? (response as { code?: string }).code : undefined;
}

describe('PlotBranchService · 建分支与挂载守卫', () => {
  it('在一级节点上建一级分支，并推进树版本', async () => {
    await createTree();
    const mount = await createMainNode();
    const result = await service.createBranch(fixture.authorId, fixture.workId, {
      parent_node_id: mount.id,
      name: '支线A'
    });
    expect(result.branches).toHaveLength(1);
    expect(result.branches[0]).toMatchObject({
      parent_branch_id: null,
      parent_node_id: mount.id,
      name: '支线A',
      sort_order: 0
    });
    expect(result.version).toBe(3);
  });

  it('允许在父分支节点上再建一层子分支，更深返回 422', async () => {
    await createTree();
    const mount = await createMainNode();
    const top = await service.createBranch(fixture.authorId, fixture.workId, {
      parent_node_id: mount.id,
      name: '一级'
    });
    const topId = top.branches[0]!.id;
    const branchNode = await createBranchNode(topId);
    const sub = await service.createBranch(fixture.authorId, fixture.workId, {
      parent_node_id: branchNode.id,
      parent_branch_id: topId,
      name: '二级'
    });
    expect(sub.branches.find((branch) => branch.name === '二级')?.parent_branch_id).toBe(topId);

    const subId = sub.branches.find((branch) => branch.name === '二级')!.id;
    const subNode = await createBranchNode(subId);
    const error = await reject(
      service.createBranch(fixture.authorId, fixture.workId, {
        parent_node_id: subNode.id,
        parent_branch_id: subId,
        name: '三级'
      })
    );
    expect(error).toBeInstanceOf(UnprocessableEntityException);
    expect(codeOf(error)).toBe('PLOT_BRANCH_DEPTH_EXCEEDED');
  });

  it('一级分支只能挂主线节点，子分支只能挂父分支节点', async () => {
    await createTree();
    const mount = await createMainNode();
    const top = await service.createBranch(fixture.authorId, fixture.workId, {
      parent_node_id: mount.id,
      name: '一级'
    });
    const topId = top.branches[0]!.id;
    const branchNode = await createBranchNode(topId);

    const mismatch = await reject(
      service.createBranch(fixture.authorId, fixture.workId, { parent_node_id: branchNode.id, name: '挂错' })
    );
    expect(mismatch).toBeInstanceOf(UnprocessableEntityException);
    expect(codeOf(mismatch)).toBe('PLOT_BRANCH_MOUNT_MISMATCH');

    const mismatchSub = await reject(
      service.createBranch(fixture.authorId, fixture.workId, {
        parent_node_id: mount.id,
        parent_branch_id: topId,
        name: '挂错子分支'
      })
    );
    expect(mismatchSub).toBeInstanceOf(UnprocessableEntityException);
    expect(codeOf(mismatchSub)).toBe('PLOT_BRANCH_MOUNT_MISMATCH');
  });

  it('挂载节点不存在返回 409', async () => {
    await createTree();
    const error = await reject(
      service.createBranch(fixture.authorId, fixture.workId, {
        parent_node_id: crypto.randomUUID(),
        name: '幽灵分支'
      })
    );
    expect(error).toBeInstanceOf(ConflictException);
    expect(codeOf(error)).toBe('PLOT_BRANCH_MOUNT_MISSING');
  });

  it('过期的 expected_version 返回 409', async () => {
    await createTree();
    const mount = await createMainNode();
    const error = await reject(
      service.createBranch(fixture.authorId, fixture.workId, {
        parent_node_id: mount.id,
        name: '支线',
        expected_version: 1
      })
    );
    expect(error).toBeInstanceOf(ConflictException);
    expect(codeOf(error)).toBe('PLOT_VERSION_CONFLICT');
  });

  it('单树分支超过 200 时返回 422', async () => {
    await createTree();
    const mount = await createMainNode();
    const tree = await treeService.getTree(fixture.authorId, fixture.workId);
    const repository = fixture.dataSource.getRepository(PlotBranchEntity);
    await repository.save(
      Array.from({ length: 200 }, (_, index) =>
        repository.create({
          id: crypto.randomUUID(),
          tree_id: tree.tree!.id,
          parent_branch_id: null,
          parent_node_id: mount.id,
          name: `批量${index}`,
          sort_order: index
        })
      )
    );
    const error = await reject(
      service.createBranch(fixture.authorId, fixture.workId, { parent_node_id: mount.id, name: '超额' })
    );
    expect(error).toBeInstanceOf(UnprocessableEntityException);
    expect(codeOf(error)).toBe('PLOT_BRANCH_LIMIT');
  });
});

describe('PlotBranchService · 改、排序与删除', () => {
  it('改名与排序推进版本，挂载点保持不变', async () => {
    await createTree();
    const mount = await createMainNode();
    const created = await service.createBranch(fixture.authorId, fixture.workId, {
      parent_node_id: mount.id,
      name: '旧名'
    });
    const branchId = created.branches[0]!.id;
    const updated = await service.updateBranch(fixture.authorId, fixture.workId, branchId, {
      name: '新名',
      sort_order: 5
    });
    expect(updated.branches[0]).toMatchObject({ name: '新名', sort_order: 5, parent_node_id: mount.id });
    expect(updated.version).toBe(created.version + 1);
  });

  it('批量排序只允许同父级，跨父级返回 422', async () => {
    await createTree();
    const mount = await createMainNode();
    const first = await service.createBranch(fixture.authorId, fixture.workId, {
      parent_node_id: mount.id,
      name: '一级A'
    });
    const firstId = first.branches[0]!.id;
    const second = await service.createBranch(fixture.authorId, fixture.workId, {
      parent_node_id: mount.id,
      name: '一级B'
    });
    const secondId = second.branches.find((branch) => branch.name === '一级B')!.id;
    const reordered = await service.reorderBranches(fixture.authorId, fixture.workId, {
      branches: [
        { branch_id: secondId, sort_order: 0 },
        { branch_id: firstId, sort_order: 1 }
      ]
    });
    expect(reordered.branches.map((branch) => branch.id)).toEqual([secondId, firstId]);

    const branchNode = await createBranchNode(firstId);
    const sub = await service.createBranch(fixture.authorId, fixture.workId, {
      parent_node_id: branchNode.id,
      parent_branch_id: firstId,
      name: '子分支'
    });
    const subId = sub.branches.find((branch) => branch.name === '子分支')!.id;
    const error = await reject(
      service.reorderBranches(fixture.authorId, fixture.workId, {
        branches: [
          { branch_id: secondId, sort_order: 0 },
          { branch_id: subId, sort_order: 0 }
        ]
      })
    );
    expect(error).toBeInstanceOf(UnprocessableEntityException);
    expect(codeOf(error)).toBe('PLOT_BRANCH_MOUNT_MISMATCH');
  });

  it('非空分支删除返回 409，空分支可删且主线不受影响', async () => {
    await createTree();
    const mount = await createMainNode();
    const top = await service.createBranch(fixture.authorId, fixture.workId, {
      parent_node_id: mount.id,
      name: '一级'
    });
    const topId = top.branches[0]!.id;
    const branchNode = await createBranchNode(topId);
    await service.createBranch(fixture.authorId, fixture.workId, {
      parent_node_id: branchNode.id,
      parent_branch_id: topId,
      name: '子分支'
    });

    const nonEmpty = await reject(service.deleteBranch(fixture.authorId, fixture.workId, topId));
    expect(nonEmpty).toBeInstanceOf(ConflictException);
    expect(codeOf(nonEmpty)).toBe('PLOT_BRANCH_NOT_EMPTY');

    const empty = await service.createBranch(fixture.authorId, fixture.workId, {
      parent_node_id: mount.id,
      name: '空分支'
    });
    const emptyId = empty.branches.find((branch) => branch.name === '空分支')!.id;
    const deleted = await service.deleteBranch(fixture.authorId, fixture.workId, emptyId);
    expect(deleted.branches.find((branch) => branch.id === emptyId)).toBeUndefined();

    const main = await treeService.getTree(fixture.authorId, fixture.workId);
    expect(main.nodes.map((node) => node.id)).toEqual([mount.id]);
  });
});

describe('PlotBranchService · 作用域读取', () => {
  it('主线只返回主线节点，分支视图返回该分支节点与只读挂载点', async () => {
    await createTree();
    const mount = await createMainNode('挂载点');
    const created = await service.createBranch(fixture.authorId, fixture.workId, {
      parent_node_id: mount.id,
      name: '支线A'
    });
    const branchId = created.branches[0]!.id;
    const branchNode = await createBranchNode(branchId, '分支内节点');

    const main = await treeService.getTree(fixture.authorId, fixture.workId);
    expect(main.branch_scope).toBe('main');
    expect(main.nodes.map((node) => node.id)).toEqual([mount.id]);
    expect(main.branches?.map((branch) => branch.id)).toEqual([branchId]);
    expect(main.mount_node).toBeNull();

    const scoped = await treeService.getTree(fixture.authorId, fixture.workId, { branch: branchId });
    expect(scoped.branch_scope).toBe(branchId);
    expect(scoped.nodes.map((node) => node.id)).toEqual([branchNode.id]);
    expect(scoped.mount_node).toMatchObject({ id: mount.id, title: '挂载点', branch_id: null });
  });

  it('不存在的作用域返回 404', async () => {
    await createTree();
    await expect(
      treeService.getTree(fixture.authorId, fixture.workId, { branch: crypto.randomUUID() })
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('节点创建必须与父节点处于同一作用域', async () => {
    await createTree();
    const mount = await createMainNode();
    const created = await service.createBranch(fixture.authorId, fixture.workId, {
      parent_node_id: mount.id,
      name: '支线A'
    });
    const branchId = created.branches[0]!.id;
    const branchNode = await createBranchNode(branchId);

    const error = await reject(
      treeService.createNode(fixture.authorId, fixture.workId, {
        title: '错挂主线',
        parent_id: branchNode.id,
        position: { x: 0, y: 0 }
      })
    );
    expect(error).toBeInstanceOf(UnprocessableEntityException);
    expect(codeOf(error)).toBe('PLOT_BRANCH_MOUNT_MISMATCH');
  });
});
