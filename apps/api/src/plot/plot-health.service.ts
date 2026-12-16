import {
  ConflictException,
  Inject,
  Injectable,
  NotFoundException
} from '@nestjs/common';
import type { EntityManager } from 'typeorm';
import { DataSource } from 'typeorm';
import type {
  PlotHealthIssue,
  PlotNode,
  PlotNodeStatusView,
  PlotWorkHealthResponse,
  UpdatePlotNodeStatusRequest
} from '@storyforge/contracts';
import { PLOT_HEALTH_CACHE_THRESHOLD, PLOT_HEALTH_CACHE_TTL_MS } from '@storyforge/contracts';
import { ChapterEntity } from '../database/chapter.entity';
import { VolumeEntity } from '../database/volume.entity';
import { WorkEntity } from '../database/work.entity';
import { PlotTreeEntity } from '../database/plot-tree.entity';
import { PlotNodeEntity } from '../database/plot-node.entity';
import { PlotLinkEntity } from '../database/plot-link.entity';
import { PlotBranchEntity } from '../database/plot-branch.entity';
import { PlotNodeTextAnchorEntity } from '../database/plot-node-text-anchor.entity';
import { AuditService } from '../revision/audit.service';
import { buildChapterOrder } from './chapter-order';
import { buildWorkHealthSummary, runWorkHealthCheckup } from './plot-health';
import { deriveNodeStatus, effectiveNodeStatus, toManualNodeStatus, toPlotNodeStatus } from './plot-node-status';
import { mapPlotNode } from './plot-node.mapper';

export const PLOT_NODE_HEALTH_DISABLED = 'PLOT_NODE_HEALTH_DISABLED';

interface HealthCacheEntry {
  expiresAt: number;
  generatedAt: string;
  issues: PlotHealthIssue[];
}

/**
 * W17 T06 树可观测性服务（剧情强化设计 §四）。
 *
 * - 体检只读：不写数据、不进队列、不阻断保存；四条问题都给 node_id 供前端跳转；
 * - 节点状态不新增第二套状态机：derived_status 由锚点推导，手改写 manual_status 并标记来源；
 * - 500 节点以上缓存 5 分钟，refresh=true 强制重算；锚点/手改变化立即失效缓存。
 */
@Injectable()
export class PlotHealthService {
  private readonly cache = new Map<string, HealthCacheEntry>();

  constructor(
    @Inject(DataSource) private readonly dataSource: DataSource,
    @Inject(AuditService) private readonly audit: AuditService
  ) {}

  private async assertOwnedWork(manager: EntityManager, authorId: string, workId: string): Promise<void> {
    const work = await manager.getRepository(WorkEntity).findOneBy({ id: workId, author_id: authorId });
    if (!work) throw new NotFoundException('作品不存在');
  }

  /** 体检缓存失效：锚点变更、手改状态、结构变更后调用 */
  invalidate(workId: string): void {
    this.cache.delete(workId);
  }

  /** 作品级体检（GET works/:workId/plot-tree/health） */
  async getHealth(authorId: string, workId: string, refresh = false): Promise<PlotWorkHealthResponse> {
    const manager = this.dataSource.manager;
    await this.assertOwnedWork(manager, authorId, workId);
    const tree = await manager.getRepository(PlotTreeEntity).findOneBy({ work_id: workId });
    if (!tree) {
      return {
        work_id: workId,
        tree_id: null,
        generated_at: new Date().toISOString(),
        cached: false,
        issues: [],
        summary: buildWorkHealthSummary([])
      };
    }

    const cached = this.cache.get(workId);
    if (!refresh && cached && cached.expiresAt > Date.now()) {
      return {
        work_id: workId,
        tree_id: tree.id,
        generated_at: cached.generatedAt,
        cached: true,
        issues: cached.issues,
        summary: buildWorkHealthSummary(cached.issues)
      };
    }

    const [nodes, links, branches, anchors, volumes, chapters] = await Promise.all([
      manager.getRepository(PlotNodeEntity).find({ where: { tree_id: tree.id } }),
      manager.getRepository(PlotLinkEntity).find({ where: { tree_id: tree.id } }),
      manager.getRepository(PlotBranchEntity).find({ where: { tree_id: tree.id } }),
      manager.getRepository(PlotNodeTextAnchorEntity).find({ where: { work_id: workId } }),
      manager.getRepository(VolumeEntity).find({ where: { work_id: workId } }),
      manager.getRepository(ChapterEntity).find({ where: { work_id: workId } })
    ]);

    const chapterOrder = buildChapterOrder(
      volumes.map((volume) => ({ id: volume.id, position: volume.position })),
      chapters.map((chapter) => ({ id: chapter.id, volume_id: chapter.volume_id, position: chapter.position }))
    );

    const issues = runWorkHealthCheckup({
      nodes: nodes.map((node) => ({
        id: node.id,
        title: node.title,
        parent_id: node.parent_id,
        branch_id: node.branch_id
      })),
      links: links.map((link) => ({
        id: link.id,
        source_id: link.source_id,
        target_id: link.target_id,
        type: link.type as 'linear' | 'non_linear'
      })),
      branches: branches.map((branch) => ({
        id: branch.id,
        name: branch.name,
        parent_node_id: branch.parent_node_id
      })),
      anchors: anchors.map((anchor) => ({
        node_id: anchor.node_id,
        chapter_id: anchor.chapter_id,
        status: anchor.status as 'active' | 'invalid'
      })),
      chapterOrder
    });

    const generatedAt = new Date().toISOString();
    if (nodes.length >= PLOT_HEALTH_CACHE_THRESHOLD) {
      this.cache.set(workId, {
        expiresAt: Date.now() + PLOT_HEALTH_CACHE_TTL_MS,
        generatedAt,
        issues
      });
    } else {
      this.cache.delete(workId);
    }

    return {
      work_id: workId,
      tree_id: tree.id,
      generated_at: generatedAt,
      cached: false,
      issues,
      summary: buildWorkHealthSummary(issues)
    };
  }

  /** 手改落笔状态（PATCH works/:workId/plot-tree/nodes/:nodeId/status）；status=null 清除手改 */
  async updateNodeStatus(
    authorId: string,
    workId: string,
    nodeId: string,
    input: UpdatePlotNodeStatusRequest
  ): Promise<{ status: PlotNodeStatusView; node: PlotNode; version: number }> {
    const result = await this.dataSource.transaction(async (manager) => {
      await this.assertOwnedWork(manager, authorId, workId);
      const tree = await manager.getRepository(PlotTreeEntity).findOneBy({ work_id: workId });
      if (!tree) throw new NotFoundException('剧情树不存在');
      if (input.expected_version !== undefined && input.expected_version !== tree.version) {
        throw new ConflictException({ code: 'PLOT_VERSION_CONFLICT', current_version: tree.version });
      }
      const repository = manager.getRepository(PlotNodeEntity);
      const node = await repository.findOneBy({ id: nodeId, tree_id: tree.id });
      if (!node) throw new NotFoundException('剧情节点不存在');

      const before = effectiveNodeStatus(
        toPlotNodeStatus(node.derived_status),
        toManualNodeStatus(node.manual_status)
      );
      node.manual_status = input.status ?? null;
      node.status_source = input.status ? 'manual' : 'derived';
      node.updated_at = new Date();
      const saved = await repository.save(node);
      const after = effectiveNodeStatus(
        toPlotNodeStatus(saved.derived_status),
        toManualNodeStatus(saved.manual_status)
      );
      await this.audit.record(
        authorId,
        'plot_node_status_update',
        'plot_node',
        saved.id,
        {
          work_id: workId,
          node_id: saved.id,
          from_status: before.status,
          to_status: after.status,
          from_source: before.source,
          to_source: after.source
        },
        workId,
        manager
      );
      return {
        status: {
          node_id: saved.id,
          status: after.status,
          derived_status: toPlotNodeStatus(saved.derived_status),
          manual_status: toManualNodeStatus(saved.manual_status),
          source: after.source
        },
        node: mapPlotNode(saved),
        version: tree.version
      };
    });
    this.invalidate(workId);
    return result;
  }

  /**
   * 按锚点重算 derived_status（锚点建立/解除/失效后调用）。
   * 手改状态不被覆盖：只更新 derived_status 列，不改 manual_status / status_source。
   */
  async recomputeDerivedStatus(manager: EntityManager, workId: string, nodeIds: string[]): Promise<void> {
    const unique = [...new Set(nodeIds)];
    if (unique.length === 0) return;
    const rows = await manager
      .getRepository(PlotNodeTextAnchorEntity)
      .createQueryBuilder('anchor')
      .select('anchor.node_id', 'node_id')
      .addSelect(`count(*) FILTER (WHERE anchor.status = 'active')`, 'active')
      .addSelect(`count(*) FILTER (WHERE anchor.status = 'invalid')`, 'invalid')
      .where('anchor.work_id = :workId', { workId })
      .andWhere('anchor.node_id IN (:...nodeIds)', { nodeIds: unique })
      .groupBy('anchor.node_id')
      .getRawMany<{ node_id: string; active: string; invalid: string }>();

    const byNode = new Map(
      rows.map((row) => [row.node_id, { active: Number(row.active), invalid: Number(row.invalid) }])
    );
    const repository = manager.getRepository(PlotNodeEntity);
    for (const nodeId of unique) {
      const derived = deriveNodeStatus(byNode.get(nodeId) ?? { active: 0, invalid: 0 });
      await repository.update({ id: nodeId }, { derived_status: derived });
    }
    this.invalidate(workId);
  }
}
