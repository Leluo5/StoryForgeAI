import { randomUUID } from 'node:crypto';
import {
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
  UnprocessableEntityException
} from '@nestjs/common';
import type { EntityManager } from 'typeorm';
import { DataSource, In } from 'typeorm';
import type {
  PlotChangeType,
  PlotGroup,
  PlotLink,
  PlotNode,
  PlotVersion,
  PlotVersionDiff
} from '@storyforge/contracts';
import { PlotBranchEntity } from '../database/plot-branch.entity';
import { PlotGroupEntity } from '../database/plot-group.entity';
import { PlotLinkEntity } from '../database/plot-link.entity';
import { PlotNodeEntity } from '../database/plot-node.entity';
import { PlotNodeTextAnchorEntity } from '../database/plot-node-text-anchor.entity';
import { PlotTreeEntity } from '../database/plot-tree.entity';
import { PlotVersionEntity } from '../database/plot-version.entity';
import { WorkEntity } from '../database/work.entity';
import { AuditService } from '../revision/audit.service';
import { mapPlotBranch } from './plot-branch.mapper';
import {
  diffSnapshots,
  emptySnapshot,
  summarizeSnapshotDiff,
  toVersionDiff,
  type PlotSnapshot
} from './plot-version-diff';

export interface RecordVersionOptions {
  change_type: PlotChangeType;
  note?: string | undefined;
  // 回滚版本的父为回滚前版本；缺省取当前最新版本号
  parent_version_no?: number | null | undefined;
  restored_from_version_no?: number | null | undefined;
  // 回滚时直接写入目标快照，避免在重建后重新采样
  snapshot?: PlotSnapshot | undefined;
}

export interface RollbackVersionInput {
  confirm: boolean;
  expected_version?: number | undefined;
}

export interface PlotRollbackResult {
  changed: boolean;
  restored_to: number;
  new_version_no: number | null;
  removed_nodes: number;
  added_nodes: number;
  removed_anchors: number;
}

function mapVersion(entity: PlotVersionEntity): PlotVersion {
  return {
    id: entity.id,
    tree_id: entity.tree_id,
    version_no: entity.version_no,
    parent_version_no: entity.parent_version_no,
    restored_from_version_no: entity.restored_from_version_no,
    change_type: entity.change_type,
    note: entity.note,
    diff_summary: entity.diff_summary,
    created_by: entity.created_by,
    created_at: entity.created_at.toISOString()
  };
}

function snapshotNode(entity: PlotNodeEntity): PlotNode {
  return {
    id: entity.id,
    tree_id: entity.tree_id,
    parent_id: entity.parent_id,
    branch_id: entity.branch_id,
    sibling_order: entity.sibling_order,
    title: entity.title,
    summary: entity.summary,
    content: entity.content,
    attributes: entity.attributes as PlotNode['attributes'],
    position: { x: entity.position_x, y: entity.position_y },
    group_id: entity.group_id,
    origin: entity.origin as PlotNode['origin'],
    created_at: entity.created_at.toISOString(),
    updated_at: entity.updated_at.toISOString()
  };
}

function snapshotLink(entity: PlotLinkEntity): PlotLink {
  return {
    id: entity.id,
    tree_id: entity.tree_id,
    source_id: entity.source_id,
    target_id: entity.target_id,
    type: entity.type,
    label: entity.label,
    causal_type: entity.causal_type ?? null,
    created_at: entity.created_at.toISOString()
  };
}

function snapshotGroup(entity: PlotGroupEntity): PlotGroup {
  return {
    id: entity.id,
    tree_id: entity.tree_id,
    name: entity.name,
    kind: entity.kind as PlotGroup['kind'],
    order_index: entity.order_index,
    created_at: entity.created_at.toISOString(),
    updated_at: entity.updated_at.toISOString()
  };
}

/**
 * M3c-4 剧情版本服务：全树快照、版本号顺序递增、diff、版本列表。
 *
 * 版本号唯一性依赖「同事务内先锁 plot_trees 行，再取 MAX(version_no)+1」；
 * 自动版本由确认回写 / 建树提交 / 导入 / 回滚在各自事务内调用 recordVersion 追加。
 */
@Injectable()
export class PlotVersionService {
  constructor(
    @Inject(DataSource) private readonly dataSource: DataSource,
    @Inject(AuditService) private readonly audit: AuditService
  ) {}

  /** 采集全树快照（含所有分支），与当前视图无关 */
  async captureSnapshot(manager: EntityManager, tree: PlotTreeEntity): Promise<PlotSnapshot> {
    const [branches, nodes, links, groups] = await Promise.all([
      manager.getRepository(PlotBranchEntity).find({
        where: { tree_id: tree.id },
        order: { sort_order: 'ASC', created_at: 'ASC' }
      }),
      manager.getRepository(PlotNodeEntity).find({
        where: { tree_id: tree.id },
        order: { sibling_order: 'ASC', created_at: 'ASC' }
      }),
      manager.getRepository(PlotLinkEntity).find({ where: { tree_id: tree.id } }),
      manager.getRepository(PlotGroupEntity).find({
        where: { tree_id: tree.id },
        order: { order_index: 'ASC', created_at: 'ASC' }
      })
    ]);
    return {
      schema_version: 2,
      tree: { title: tree.title },
      branches: branches.map(mapPlotBranch),
      nodes: nodes.map(snapshotNode),
      links: links.map(snapshotLink),
      groups: groups.map(snapshotGroup)
    };
  }

  /**
   * 在调用方事务内追加一个版本（调用方必须已持有 plot_trees 行锁）。
   * 未传 snapshot 时按当前库内结构采样；diff_summary 与上一版本比较后落计数。
   */
  async recordVersion(
    manager: EntityManager,
    tree: PlotTreeEntity,
    authorId: string,
    options: RecordVersionOptions
  ): Promise<PlotVersionEntity> {
    const repository = manager.getRepository(PlotVersionEntity);
    const latest = await repository.findOne({
      where: { tree_id: tree.id },
      order: { version_no: 'DESC' }
    });
    const snapshot = options.snapshot ?? (await this.captureSnapshot(manager, tree));
    const previous = latest ? (latest.snapshot as unknown as PlotSnapshot) : emptySnapshot();
    const diff = diffSnapshots(previous, snapshot);
    const versionNo = (latest?.version_no ?? 0) + 1;

    const saved = await repository.save(
      repository.create({
        id: randomUUID(),
        tree_id: tree.id,
        version_no: versionNo,
        parent_version_no:
          options.parent_version_no !== undefined ? options.parent_version_no : latest?.version_no ?? null,
        restored_from_version_no: options.restored_from_version_no ?? null,
        change_type: options.change_type,
        note: options.note?.slice(0, 200) ?? '',
        snapshot: snapshot as unknown as Record<string, unknown>,
        diff_summary: summarizeSnapshotDiff(diff),
        created_by: authorId
      })
    );

    await this.audit.record(
      authorId,
      'plot_version_create',
      'plot_version',
      saved.id,
      {
        version_no: versionNo,
        change_type: options.change_type,
        added_nodes: diff.added_nodes.length,
        removed_nodes: diff.removed_nodes.length
      },
      tree.work_id,
      manager
    );
    return saved;
  }

  /** 手动创建版本：锁树后采样整树 */
  async createVersion(authorId: string, workId: string, note?: string): Promise<PlotVersion> {
    return this.dataSource.transaction(async (manager) => {
      const tree = await this.lockTree(manager, authorId, workId);
      const saved = await this.recordVersion(manager, tree, authorId, {
        change_type: 'manual',
        note: note ?? ''
      });
      return mapVersion(saved);
    });
  }

  /** 版本列表：按版本号倒序，不返回 snapshot */
  async listVersions(authorId: string, workId: string, limit = 50): Promise<PlotVersion[]> {
    const manager = this.dataSource.manager;
    await this.assertOwnedWork(manager, authorId, workId);
    const tree = await this.findTree(manager, workId);
    if (!tree) throw new NotFoundException('剧情树不存在');
    const rows = await manager.getRepository(PlotVersionEntity).find({
      where: { tree_id: tree.id },
      order: { version_no: 'DESC' },
      take: limit
    });
    return rows.map(mapVersion);
  }

  /**
   * 版本对比：base 为指定版本快照，target 为当前结构（against=current）或指定版本。
   * added = 当前有而 base 没有（回滚该版本将删除），removed 反之（回滚将恢复）。
   */
  async diffVersion(
    authorId: string,
    workId: string,
    versionNo: number,
    against = 'current'
  ): Promise<PlotVersionDiff> {
    const manager = this.dataSource.manager;
    await this.assertOwnedWork(manager, authorId, workId);
    const tree = await this.findTree(manager, workId);
    if (!tree) throw new NotFoundException('剧情树不存在');
    const repository = manager.getRepository(PlotVersionEntity);

    const base = await repository.findOneBy({ tree_id: tree.id, version_no: versionNo });
    if (!base) throw new NotFoundException('版本不存在');

    let targetNo: number;
    let targetSnapshot: PlotSnapshot;
    if (against === 'current') {
      const latest = await repository.findOne({
        where: { tree_id: tree.id },
        order: { version_no: 'DESC' }
      });
      targetNo = latest?.version_no ?? base.version_no;
      targetSnapshot = await this.captureSnapshot(manager, tree);
    } else {
      const parsed = Number(against);
      if (!Number.isInteger(parsed) || parsed <= 0) throw new NotFoundException('版本不存在');
      const target = await repository.findOneBy({ tree_id: tree.id, version_no: parsed });
      if (!target) throw new NotFoundException('版本不存在');
      targetNo = target.version_no;
      targetSnapshot = target.snapshot as unknown as PlotSnapshot;
    }

    return toVersionDiff(
      diffSnapshots(base.snapshot as unknown as PlotSnapshot, targetSnapshot),
      base.version_no,
      targetNo
    );
  }

  /**
   * 回滚到指定版本（§5.4）：锁树 → 与当前结构比较 → 回滚前自动存版 → 按快照带原 id 重建 →
   * 写回滚版本（父为自动版本）。结构完全一致时返回 changed:false，不建版本。
   */
  async rollbackVersion(
    authorId: string,
    workId: string,
    versionNo: number,
    input: RollbackVersionInput
  ): Promise<PlotRollbackResult> {
    if (input.confirm !== true) {
      throw new UnprocessableEntityException({ code: 'PLOT_ROLLBACK_CONFIRM_REQUIRED' });
    }
    return this.dataSource.transaction(async (manager) => {
      const tree = await this.lockTree(manager, authorId, workId);
      if (input.expected_version !== undefined && input.expected_version !== tree.version) {
        throw new ConflictException({ code: 'PLOT_VERSION_CONFLICT', current_version: tree.version });
      }
      const target = await manager
        .getRepository(PlotVersionEntity)
        .findOneBy({ tree_id: tree.id, version_no: versionNo });
      if (!target) throw new NotFoundException('版本不存在');

      const snapshot = target.snapshot as unknown as PlotSnapshot;
      const current = await this.captureSnapshot(manager, tree);
      const diff = diffSnapshots(current, snapshot);
      const changeCount =
        diff.added_nodes.length +
        diff.removed_nodes.length +
        diff.modified_nodes.length +
        diff.added_links.length +
        diff.removed_links.length +
        diff.added_branches.length +
        diff.removed_branches.length;
      if (current.tree.title === snapshot.tree.title && changeCount === 0) {
        return {
          changed: false,
          restored_to: versionNo,
          new_version_no: null,
          removed_nodes: 0,
          added_nodes: 0,
          removed_anchors: 0
        };
      }

      // 被删除节点的锚点会随节点级联删除，先计数供前端提示
      const targetNodeIds = new Set(snapshot.nodes.map((node) => node.id));
      const removedNodeIds = current.nodes.filter((node) => !targetNodeIds.has(node.id)).map((node) => node.id);
      const removedAnchors = removedNodeIds.length
        ? await manager
            .getRepository(PlotNodeTextAnchorEntity)
            .count({ where: { tree_id: tree.id, node_id: In(removedNodeIds) } })
        : 0;

      const auto = await this.recordVersion(manager, tree, authorId, {
        change_type: 'auto',
        note: '回滚前自动保存',
        snapshot: current
      });
      await this.applySnapshot(manager, tree, snapshot);
      const rollback = await this.recordVersion(manager, tree, authorId, {
        change_type: 'rollback',
        note: `回滚到版本 ${versionNo}`,
        parent_version_no: auto.version_no,
        restored_from_version_no: versionNo,
        snapshot
      });
      await this.audit.record(
        authorId,
        'plot_version_rollback',
        'plot_version',
        rollback.id,
        {
          restored_from: versionNo,
          parent_version_no: auto.version_no,
          removed_nodes: diff.removed_nodes.length,
          added_nodes: diff.added_nodes.length,
          removed_anchors: removedAnchors,
          version: tree.version
        },
        workId,
        manager
      );
      return {
        changed: true,
        restored_to: versionNo,
        new_version_no: rollback.version_no,
        removed_nodes: diff.removed_nodes.length,
        added_nodes: diff.added_nodes.length,
        removed_anchors: removedAnchors
      };
    });
  }

  /**
   * 按快照重建结构（带原 id）：
   * 先清空节点外键引用，再删多余节点，整体重建分组/分支/连线，最后回填父子与分支归属。
   * 节点保留原 id，锚点与推衍会话引用不失效；仅被删除节点上的锚点随外键级联。
   */
  private async applySnapshot(
    manager: EntityManager,
    tree: PlotTreeEntity,
    snapshot: PlotSnapshot
  ): Promise<void> {
    const nodeRepository = manager.getRepository(PlotNodeEntity);
    const groupRepository = manager.getRepository(PlotGroupEntity);
    const branchRepository = manager.getRepository(PlotBranchEntity);
    const linkRepository = manager.getRepository(PlotLinkEntity);

    const currentNodes = await nodeRepository.find({ where: { tree_id: tree.id } });
    const currentById = new Map(currentNodes.map((node) => [node.id, node]));
    const targetNodeIds = new Set(snapshot.nodes.map((node) => node.id));

    // 1. 解除节点外键，避免删分组/分支/父节点时级联误删存活节点
    await nodeRepository
      .createQueryBuilder()
      .update()
      .set({ parent_id: null, branch_id: null, group_id: null })
      .where('tree_id = :treeId', { treeId: tree.id })
      .execute();

    const removedNodeIds = currentNodes.filter((node) => !targetNodeIds.has(node.id)).map((node) => node.id);
    if (removedNodeIds.length) await nodeRepository.delete(removedNodeIds);

    // 2. 连线/分组/分支整体重建（均无外部强引用，节点外键已解除）
    await linkRepository.delete({ tree_id: tree.id });
    await groupRepository.delete({ tree_id: tree.id });
    await branchRepository.delete({ tree_id: tree.id });

    for (const group of snapshot.groups) {
      await groupRepository.save(
        groupRepository.create({
          id: group.id,
          tree_id: tree.id,
          name: group.name,
          kind: group.kind,
          order_index: group.order_index,
          created_at: new Date(group.created_at),
          updated_at: new Date(group.updated_at)
        })
      );
    }

    // 3. 节点按 id 复用，缺失的补建（父子/分支稍后回填）
    for (const node of snapshot.nodes) {
      const fields = {
        sibling_order: node.sibling_order,
        title: node.title,
        summary: node.summary,
        content: node.content,
        attributes: node.attributes as unknown as Record<string, unknown>,
        position_x: node.position.x,
        position_y: node.position.y,
        group_id: node.group_id,
        origin: node.origin
      };
      if (currentById.has(node.id)) {
        // jsonb 字段的 QueryDeepPartialEntity 推断过窄，此处按实体列写入
        await nodeRepository.update({ id: node.id, tree_id: tree.id }, fields as never);
      } else {
        await nodeRepository.save(
          nodeRepository.create({
            id: node.id,
            tree_id: tree.id,
            parent_id: null,
            branch_id: null,
            ...fields,
            created_at: new Date(node.created_at),
            updated_at: new Date(node.updated_at)
          } as never)
        );
      }
    }

    // 4. 分支先建一级再建子级，保证 parent_branch_id 外键可解析
    const topBranches = snapshot.branches.filter((branch) => branch.parent_branch_id === null);
    const childBranches = snapshot.branches.filter((branch) => branch.parent_branch_id !== null);
    for (const branch of [...topBranches, ...childBranches]) {
      await branchRepository.save(
        branchRepository.create({
          id: branch.id,
          tree_id: tree.id,
          parent_branch_id: branch.parent_branch_id,
          parent_node_id: branch.parent_node_id,
          name: branch.name,
          sort_order: branch.sort_order,
          created_at: new Date(branch.created_at),
          updated_at: new Date(branch.updated_at)
        })
      );
    }

    // 5. 回填节点父子与分支归属
    for (const node of snapshot.nodes) {
      await nodeRepository.update(
        { id: node.id, tree_id: tree.id },
        { parent_id: node.parent_id, branch_id: node.branch_id ?? null }
      );
    }

    // 6. 连线按原 id 重建
    for (const link of snapshot.links) {
      await linkRepository.save(
        linkRepository.create({
          id: link.id,
          tree_id: tree.id,
          source_id: link.source_id,
          target_id: link.target_id,
          type: link.type,
          causal_type: link.causal_type ?? null,
          label: link.label,
          created_at: new Date(link.created_at)
        })
      );
    }

    // 7. 标题随快照恢复并推进结构版本
    await manager.getRepository(PlotTreeEntity).update(
      { id: tree.id },
      { title: snapshot.tree.title, version: tree.version + 1, updated_at: new Date() }
    );
    tree.title = snapshot.tree.title;
    tree.version += 1;
  }

  private async assertOwnedWork(manager: EntityManager, authorId: string, workId: string): Promise<void> {
    const work = await manager.getRepository(WorkEntity).findOneBy({ id: workId, author_id: authorId });
    if (!work) throw new NotFoundException('作品不存在');
  }

  private async findTree(manager: EntityManager, workId: string): Promise<PlotTreeEntity | null> {
    return manager.getRepository(PlotTreeEntity).findOneBy({ work_id: workId });
  }

  private async lockTree(manager: EntityManager, authorId: string, workId: string): Promise<PlotTreeEntity> {
    await this.assertOwnedWork(manager, authorId, workId);
    const tree = await manager
      .getRepository(PlotTreeEntity)
      .createQueryBuilder('t')
      .setLock('pessimistic_write')
      .where('t.work_id = :workId', { workId })
      .getOne();
    if (!tree) throw new NotFoundException('剧情树不存在');
    return tree;
  }
}
