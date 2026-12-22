import { Inject, Injectable, NotFoundException, Optional } from '@nestjs/common';
import { DataSource } from 'typeorm';
import {
  resolveSubgraphBudget,
  subgraphResultSchema,
  type SubgraphBudget,
  type SubgraphPreviewResponse,
  type SubgraphReason,
  type SubgraphRequest,
  type SubgraphStrategy
} from '@storyforge/contracts';
import { env } from '../../config/env';
import { WorkEntity } from '../../database/work.entity';
import { RuntimeFlagsService } from '../../runtime-flags/runtime-flags.service';
import { applyTagFilter } from './tag-filter';
import { expandSubgraph } from './expander';
import { buildNodes, truncateDraft } from './graph-view';
import { renderSubgraph } from './renderer';
import { resolveFocusIds, resolveStrategy, selectSeeds } from './seed-selector';
import { SubgraphSourceLoader } from './source-loader.service';

// M3c-7 T07 预览服务（技术方案 §7.1/§7.3/§8、任务规划 T07、门禁 G3）
// 编排：来源快照 → 种子 → 扩展打分 → 标签加权 → 截断 → 节点视图 → 渲染/预算
// - 作品归属：非作者统一 404，不泄露资源存在性（跨作品不进入，D11）
// - 开关关闭：返回空子图 + 全零 meta，不写事件、不查图谱（D14）
// - 无种子：空子图 + reasons=[no_seed]，生成继续（D07）
// - 图谱异常：fail-open 返回空子图 + reasons=[source_error]（D08），不抛 5xx

@Injectable()
export class SubgraphService {
  constructor(
    @Inject(DataSource) private readonly dataSource: DataSource,
    @Inject(SubgraphSourceLoader) private readonly loader: SubgraphSourceLoader,
    /** 批次 4（敏感）：AI_SUBGRAPH_INJECTION 运行态判定；缺省注入（单测直接 new）时回落 env 直读 */
    @Optional()
    @Inject(RuntimeFlagsService)
    private readonly runtimeFlags: RuntimeFlagsService | null = null
  ) {}

  /**
   * @param options.chapterId 章节 id：T08 任务接入时传入，用于 scene_write 种子取章节出场（T03）
   */
  async build(
    authorId: string,
    workId: string,
    request: SubgraphRequest,
    options?: { chapterId?: string | null }
  ): Promise<SubgraphPreviewResponse> {
    await this.assertWorkOwned(authorId, workId);
    const budget = resolveSubgraphBudget(request.task_type, request.budget);
    // 策略如实：faction_names 非空即 D（D-9），否则按任务类型映射；空结果/降级也用它
    const strategy = resolveStrategy(request);
    // 焦点集合含 extras（卷 F 第五部：extraFocusIds 并入 focusIds），打分/标签豁免/渲染同权
    const focusIds = resolveFocusIds(request);

    const injectionEnabled = this.runtimeFlags
      ? await this.runtimeFlags.isEnabled('AI_SUBGRAPH_INJECTION', { authorId, workId })
      : env.AI_SUBGRAPH_INJECTION;
    if (!injectionEnabled) {
      return emptyResult(request, strategy, budget);
    }

    try {
      const source = await this.loader.load(authorId, workId, { chapterId: options?.chapterId ?? null });
      const selection = selectSeeds(source, request);
      const draft = expandSubgraph(source, request, selection);
      const tagged = applyTagFilter({
        source,
        draft,
        filter: request.tag_filter,
        focusCharacterIds: focusIds
      });
      const truncated = truncateDraft({ draft: tagged.draft, nodeBoost: tagged.node_boost });
      const nodes = buildNodes({ source, draft: truncated.draft });
      const rendered = renderSubgraph({
        nodes,
        edges: truncated.draft.edges,
        budget,
        focusCharacterIds: focusIds,
        nodeBoost: tagged.node_boost
      });

      const reasons: SubgraphReason[] = [];
      if (selection.seed_ids.length === 0) reasons.push('no_seed');
      for (const reason of rendered.reasons) {
        if (!reasons.includes(reason)) reasons.push(reason);
      }

      return subgraphResultSchema.parse({
        nodes,
        edges: truncated.draft.edges,
        rendered: rendered.rendered,
        meta: {
          task_type: request.task_type,
          strategy: selection.strategy,
          seed_ids: selection.seed_ids,
          node_count: nodes.length,
          edge_count: truncated.draft.edges.length,
          budget,
          used: rendered.used,
          truncated: truncated.truncated || rendered.truncated,
          degraded: rendered.degraded,
          reasons: reasons.slice(0, 3),
          tag_hits: tagged.tag_hits,
          extra_focus_ids: selection.extra_focus_ids,
          extra_entry_ids: request.extra_entry_ids,
          merged_edges: draft.merged_edge_ids,
          missing_relations: draft.missing_relation_ids,
          unresolved_targets: draft.unresolved_targets
        }
      });
    } catch {
      // 注入失败不得阻断写作（§8）：返回空子图并标记 source_error
      return emptyResult(request, strategy, budget, ['source_error']);
    }
  }

  private async assertWorkOwned(authorId: string, workId: string): Promise<void> {
    const work = await this.dataSource.getRepository(WorkEntity).findOneBy({ id: workId });
    if (!work || work.author_id !== authorId) {
      throw new NotFoundException({ code: 'WORK_NOT_FOUND', message: '作品不存在' });
    }
  }
}

function emptyResult(
  request: SubgraphRequest,
  strategy: SubgraphStrategy,
  budget: SubgraphBudget,
  reasons: SubgraphReason[] = []
): SubgraphPreviewResponse {
  return {
    nodes: [],
    edges: [],
    rendered: '',
    meta: {
      task_type: request.task_type,
      strategy,
      seed_ids: [],
      node_count: 0,
      edge_count: 0,
      budget,
      used: 0,
      truncated: false,
      degraded: false,
      reasons,
      tag_hits: [],
      extra_focus_ids: [],
      extra_entry_ids: [],
      merged_edges: [],
      missing_relations: [],
      unresolved_targets: []
    }
  };
}
