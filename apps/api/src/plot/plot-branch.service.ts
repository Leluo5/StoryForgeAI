import { randomUUID } from 'node:crypto';
import {
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
  UnprocessableEntityException
} from '@nestjs/common';
import type { EntityManager } from 'typeorm';
import { DataSource } from 'typeorm';
import type { PlotBranch } from '@storyforge/contracts';
import { PlotBranchEntity } from '../database/plot-branch.entity';
import { PlotNodeEntity } from '../database/plot-node.entity';
import { PlotTreeEntity } from '../database/plot-tree.entity';
import { AuditService } from '../revision/audit.service';
import { mapPlotBranch } from './plot-branch.mapper';
import { PlotTreeService } from './plot-tree.service';

/** 单树分支数量上限（D1/§5.2） */
export const PLOT_BRANCH_MAX = 200;

export interface CreatePlotBranchInput {
  parent_node_id: string;
  parent_branch_id?: string | null | undefined;
  name: string;
  sort_order?: number | undefined;
  expected_version?: number | undefined;
}

export interface UpdatePlotBranchInput {
  name?: string | undefined;
  sort_order?: number | undefined;
  expected_version?: number | undefined;
}

export interface ReorderPlotBranchesInput {
  branches: Array<{ branch_id: string; sort_order: number }>;
  expected_version?: number | undefined;
}

export interface PlotBranchListResult {
  branches: PlotBranch[];
  version: number;
}

/**
 * M3c-4 剧情分支服务：作用域守卫、建/改/删分支与批量排序。
 *
 * 守卫顺序固定（§5.2）：
 *  1. 分支归属本树（跨作品一律 404，不泄露存在性）；
 *  2. 深度：子分支的父分支必须是一级分支，最多两层；
 *  3. 挂载一致性：一级分支挂主线节点，子分支挂父分支内节点；
 *  4. 删除保护：有直系节点或子分支即拒绝；
 *  5. 结构版本：写操作推进 plot_trees.version 并校验 expected_version。
 */
@Injectable()
export class PlotBranchService {
  constructor(
    @Inject(DataSource) private readonly dataSource: DataSource,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(PlotTreeService) private readonly plotTree: PlotTreeService
  ) {}

  private async withLockedTree<T>(
    authorId: string,
    workId: string,
    expectedVersion: number | undefined,
    handler: (manager: EntityManager, tree: PlotTreeEntity) => Promise<T>
  ): Promise<T> {
    return this.dataSource.transaction(async (manager) => {
      // 复用剧情树的归属校验与行锁，保证分支写与树写共用同一把结构锁
      const tree = await this.plotTree.assertTreeOwned(manager, authorId, workId, '');
      if (expectedVersion !== undefined && expectedVersion !== tree.version) {
        throw new ConflictException({ code: 'PLOT_VERSION_CONFLICT', current_version: tree.version });
      }
      return handler(manager, tree);
    });
  }

  private async bumpVersion(manager: EntityManager, tree: PlotTreeEntity): Promise<number> {
    const next = tree.version + 1;
    await manager.getRepository(PlotTreeEntity).update({ id: tree.id }, { version: next, updated_at: new Date() });
    tree.version = next;
    return next;
  }

  private async listBranches(manager: EntityManager, treeId: string): Promise<PlotBranchEntity[]> {
    return manager.getRepository(PlotBranchEntity).find({
      where: { tree_id: treeId },
      order: { sort_order: 'ASC', created_at: 'ASC' }
    });
  }

  private async requireBranch(manager: EntityManager, treeId: string, branchId: string): Promise<PlotBranchEntity> {
    const branch = await manager.getRepository(PlotBranchEntity).findOneBy({ id: branchId, tree_id: treeId });
    if (!branch) throw new NotFoundException('分支不存在');
    return branch;
  }

  private nextSortOrder(branches: PlotBranchEntity[], parentBranchId: string | null): number {
    return (
      branches
        .filter((branch) => branch.parent_branch_id === parentBranchId)
        .reduce((max, branch) => Math.max(max, branch.sort_order), -1) + 1
    );
  }

  /**
   * M3c-6 T18 模板落树复用：在调用方事务内建分支，不推进树版本（版本由调用方统一 bump）。
   * 校验与 createBranch 完全一致：上限 / 父分支 / 挂载点归属。
   */
  async createBranchInTransaction(
    manager: EntityManager,
    tree: PlotTreeEntity,
    input: CreatePlotBranchInput
  ): Promise<PlotBranchEntity> {
    const branches = await this.listBranches(manager, tree.id);
    if (branches.length >= PLOT_BRANCH_MAX) {
      throw new UnprocessableEntityException({ code: 'PLOT_BRANCH_LIMIT' });
    }

    const parentBranchId = input.parent_branch_id ?? null;
    if (parentBranchId) {
      const parentBranch = branches.find((branch) => branch.id === parentBranchId);
      if (!parentBranch) throw new NotFoundException('父分支不存在');
      if (parentBranch.parent_branch_id !== null) {
        throw new UnprocessableEntityException({ code: 'PLOT_BRANCH_DEPTH_EXCEEDED' });
      }
    }

    const mount = await manager
      .getRepository(PlotNodeEntity)
      .findOneBy({ id: input.parent_node_id, tree_id: tree.id });
    if (!mount) throw new ConflictException({ code: 'PLOT_BRANCH_MOUNT_MISSING' });
    if (mount.branch_id !== parentBranchId) {
      throw new UnprocessableEntityException({ code: 'PLOT_BRANCH_MOUNT_MISMATCH' });
    }

    const repository = manager.getRepository(PlotBranchEntity);
    return repository.save(
      repository.create({
        id: randomUUID(),
        tree_id: tree.id,
        parent_branch_id: parentBranchId,
        parent_node_id: input.parent_node_id,
        name: input.name,
        sort_order: input.sort_order ?? this.nextSortOrder(branches, parentBranchId)
      })
    );
  }

  /** 建分支：一级挂主线节点，子分支挂父分支内节点；最多一层 */
  async createBranch(
    authorId: string,
    workId: string,
    input: CreatePlotBranchInput
  ): Promise<PlotBranchListResult> {
    const result = await this.withLockedTree(authorId, workId, input.expected_version, async (manager, tree) => {
      const saved = await this.createBranchInTransaction(manager, tree, input);
      const version = await this.bumpVersion(manager, tree);
      const refreshed = await this.listBranches(manager, tree.id);
      return { createdId: saved.id, branches: refreshed.map(mapPlotBranch), version };
    });
    await this.audit.record(
      authorId,
      'plot_branch_create',
      'plot_branch',
      result.createdId,
      { name: input.name, parent_node_id: input.parent_node_id, parent_branch_id: input.parent_branch_id ?? null },
      workId
    );
    return { branches: result.branches, version: result.version };
  }

  /** 改分支：只允许改名与排序，挂载点不可改 */
  async updateBranch(
    authorId: string,
    workId: string,
    branchId: string,
    input: UpdatePlotBranchInput
  ): Promise<PlotBranchListResult> {
    const result = await this.withLockedTree(authorId, workId, input.expected_version, async (manager, tree) => {
      await this.requireBranch(manager, tree.id, branchId);
      const patch: Partial<PlotBranchEntity> = { updated_at: new Date() };
      if (input.name !== undefined) patch.name = input.name;
      if (input.sort_order !== undefined) patch.sort_order = input.sort_order;
      await manager.getRepository(PlotBranchEntity).update({ id: branchId, tree_id: tree.id }, patch);
      const version = await this.bumpVersion(manager, tree);
      const branches = await this.listBranches(manager, tree.id);
      return { branches: branches.map(mapPlotBranch), version };
    });
    await this.audit.record(authorId, 'plot_branch_update', 'plot_branch', branchId, { ...input }, workId);
    return result;
  }

  /** 批量排序：只允许同一父级下的分支一起排序 */
  async reorderBranches(
    authorId: string,
    workId: string,
    input: ReorderPlotBranchesInput
  ): Promise<PlotBranchListResult> {
    const result = await this.withLockedTree(authorId, workId, input.expected_version, async (manager, tree) => {
      const branches = await this.listBranches(manager, tree.id);
      const byId = new Map(branches.map((branch) => [branch.id, branch]));
      const parentIds = new Set<string | null>();
      for (const item of input.branches) {
        const branch = byId.get(item.branch_id);
        if (!branch) throw new NotFoundException('分支不存在');
        parentIds.add(branch.parent_branch_id);
      }
      if (parentIds.size > 1) {
        throw new UnprocessableEntityException({ code: 'PLOT_BRANCH_MOUNT_MISMATCH' });
      }
      const repository = manager.getRepository(PlotBranchEntity);
      for (const item of input.branches) {
        await repository.update(
          { id: item.branch_id, tree_id: tree.id },
          { sort_order: item.sort_order, updated_at: new Date() }
        );
      }
      const version = await this.bumpVersion(manager, tree);
      const refreshed = await this.listBranches(manager, tree.id);
      return { branches: refreshed.map(mapPlotBranch), version };
    });
    await this.audit.record(
      authorId,
      'plot_branch_reorder',
      'plot_branch',
      null,
      { branch_ids: input.branches.map((item) => item.branch_id) },
      workId
    );
    return result;
  }

  /** 删除分支：有直系节点或子分支即 409；删除空分支不影响主线 */
  async deleteBranch(authorId: string, workId: string, branchId: string): Promise<PlotBranchListResult> {
    const result = await this.withLockedTree(authorId, workId, undefined, async (manager, tree) => {
      await this.requireBranch(manager, tree.id, branchId);
      const nodeCount = await manager
        .getRepository(PlotNodeEntity)
        .countBy({ tree_id: tree.id, branch_id: branchId });
      const childCount = await manager
        .getRepository(PlotBranchEntity)
        .countBy({ tree_id: tree.id, parent_branch_id: branchId });
      if (nodeCount > 0 || childCount > 0) {
        throw new ConflictException({ code: 'PLOT_BRANCH_NOT_EMPTY', nodes: nodeCount, child_branches: childCount });
      }
      await manager.getRepository(PlotBranchEntity).delete({ id: branchId, tree_id: tree.id });
      const version = await this.bumpVersion(manager, tree);
      const branches = await this.listBranches(manager, tree.id);
      return { branches: branches.map(mapPlotBranch), version };
    });
    await this.audit.record(authorId, 'plot_branch_delete', 'plot_branch', branchId, {}, workId);
    return result;
  }
}
