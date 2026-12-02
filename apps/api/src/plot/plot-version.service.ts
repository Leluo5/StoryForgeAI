import { randomUUID } from 'node:crypto';
import { Inject, Injectable, NotFoundException } from '@nestjs/common';
import type { EntityManager } from 'typeorm';
import { DataSource } from 'typeorm';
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
