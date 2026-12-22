// M-Rec-1 T04 推荐编排层（recommendation.service.ts）
// 依据：docs/04-功能交付档案/M-Rec-1-智能推荐/02-技术方案.md §一 总体架构
// 流程：组装上下文 → 召回池合并（hard + work + global）→ 打分排序截断 → 缓存 → 响应
// fail-open：一跳/事件失败不阻断推荐主路径（D02）

import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { DataSource } from 'typeorm';
import {
  RECOMMEND_RETURN_MAX,
  RECOMMEND_CACHE_TTL_SECONDS,
  RECOMMEND_POOL_SOFT_CAP,
  RECOMMEND_WORK_POOL_RATIO
} from '@storyforge/contracts';
import type {
  RecommendContext,
  RecommendResponse,
  RecommendDegradeReason,
  RecommendEmptyReason
} from '@storyforge/contracts';
import { OneHopRecallService, type OneHopCandidate } from './one-hop-recall.service';
import { ScoringService, type ScoringCandidate, type ScoringContext, buildCacheKey, getCached, setCache } from './scoring.service';
import { RecommendationEventsService } from './recommendation-events.service';
import {
  RecommendationFeedbackService,
  type FeedbackAdjustments
} from './recommendation-feedback.service';
import { env } from '../../config/env';
import { RuntimeFlagsService } from '../../runtime-flags/runtime-flags.service';
import { KnowledgeRecallService } from '../knowledge-recall.service';

/** 负反馈状态指纹：进入缓存 key，避免状态变化后命中旧结果（空状态不改变 key） */
function feedbackSignature(adjustments: FeedbackAdjustments): string {
  if (adjustments.weights.size === 0 && adjustments.cooldownTypes.size === 0) return '';
  const weights = [...adjustments.weights.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([id, weight]) => `${id}:${weight}`)
    .join(',');
  const cooldown = [...adjustments.cooldownTypes].sort().join(',');
  return `fb=${weights};cd=${cooldown}`;
}

@Injectable()
export class RecommendationService {
  private readonly logger = new Logger(RecommendationService.name);
  private readonly recall: KnowledgeRecallService;

  constructor(
    @Inject(DataSource) private readonly dataSource: DataSource,
    @Inject(OneHopRecallService) private readonly oneHopRecall: OneHopRecallService,
    @Inject(ScoringService) private readonly scoring: ScoringService,
    @Inject(RecommendationEventsService) private readonly events: RecommendationEventsService,
    @Inject(RecommendationFeedbackService) private readonly feedback: RecommendationFeedbackService,
    /** 分层软召回 A–E（KNOWLEDGE_RECALL_LAYERED 开启时替换候选来源；缺省现建，测试可直接 new） */
    @Optional()
    @Inject(KnowledgeRecallService)
    recall: KnowledgeRecallService | null = null,
    /** 运行态开关；缺省回落 env（默认关，行为与改造前一致） */
    @Optional()
    @Inject(RuntimeFlagsService)
    private readonly runtimeFlags: RuntimeFlagsService | null = null
  ) {
    this.recall = recall ?? new KnowledgeRecallService(dataSource);
  }

  /**
   * 推荐主流程：召回 → 打分 → 截断 → 响应
   */
  async recommend(
    authorId: string,
    workId: string,
    ctx: RecommendContext
  ): Promise<RecommendResponse> {
    const degradeReasons: RecommendDegradeReason[] = [];

    // 1. 负反馈降权状态（fail-open，空状态不影响主路径）；先读再查缓存，指纹进入 cache key
    const feedback = await this.feedback.loadAdjustments(authorId, workId);

    // 2. 检查缓存
    const cacheKey = buildCacheKey(
      workId,
      ctx.chapter_id,
      ctx.scene_character_ids,
      [...ctx.work_tags, ...ctx.chapter_tags],
      ctx.surface,
      feedbackSignature(feedback)
    );
    const cached = getCached(cacheKey);
    if (cached) {
      return {
        req_id: ctx.req_id ?? null,
        items: cached.slice(0, ctx.limit).map(this.toResponseItem),
        pool_size: cached.length,
        degraded: false,
        reasons: [],
        empty_reason: null
      };
    }

    // 3. 一跳召回（fail-open）
    let oneHopCandidates: OneHopCandidate[] = [];
    try {
      const oneHop = await this.oneHopRecall.recallOneHop(
        authorId,
        workId,
        ctx.scene_character_ids,
        { sceneCharacterNames: ctx.scene_character_names, chapterId: ctx.chapter_id ?? null }
      );
      oneHopCandidates = oneHop.candidates;
      if (oneHop.degraded) {
        degradeReasons.push(...oneHop.reasons);
      }
    } catch (e) {
      this.logger.warn(`[m-rec-1] one-hop recall failed: ${(e as Error).message}`);
      degradeReasons.push('one_hop_failed');
    }

    // 4. work pool + global pool 召回（开关开启时走 A–E 分层软召回，关闭时按 updated_at 取满）
    const poolCandidates = await this.loadPoolCandidates(authorId, workId, ctx);

    // 5. 合并去重（一跳 hard 优先）
    const merged = this.mergeCandidates(oneHopCandidates, poolCandidates);

    // 6. 行为信号（fail-open）
    const signals = await this.events.loadSignals(authorId, workId);

    // 7. 打分排序截断（冷却类型在打分前过滤，per-entry 系数乘进 score）
    const scoringCtx: ScoringContext = {
      surface: ctx.surface,
      ...(ctx.task_type != null ? { taskType: ctx.task_type } : {}),
      textWindow: ctx.text_window,
      sceneCharacterIds: ctx.scene_character_ids,
      sceneCharacterNames: ctx.scene_character_names,
      workTags: ctx.work_tags,
      chapterTags: ctx.chapter_tags,
      recentRefIds: ctx.recent_ref_ids
    };

    let items = this.scoring.rank(merged, scoringCtx, signals, {
      limit: ctx.limit,
      excludeIds: ctx.exclude_ids,
      feedback
    });

    // 8. 冷启动兜底
    let emptyReason: RecommendEmptyReason | null = null;
    if (items.length === 0) {
      items = this.scoring.coldStart(merged, scoringCtx, ctx.limit, signals, feedback);
      if (items.length === 0) {
        emptyReason = ctx.scene_character_ids.length === 0 && !ctx.text_window
          ? 'cold_start'
          : 'no_hint';
      }
    }

    // 9. 写缓存
    if (items.length > 0) {
      setCache(cacheKey, items, RECOMMEND_CACHE_TTL_SECONDS);
    }

    return {
      req_id: ctx.req_id ?? null,
      items: items.slice(0, ctx.limit).map(this.toResponseItem),
      pool_size: merged.length,
      degraded: degradeReasons.length > 0,
      reasons: degradeReasons,
      empty_reason: emptyReason
    };
  }

  /**
   * 加载 work pool + global pool 候选
   * - 开关关（默认）：原口径——work / global 各按 updated_at 取满（80 池，work 优先 70%）
   * - 开关开且有上下文标签：复用检索 A–E 分层软召回（同一 SQL / 同一纯函数），
   *   配额与 includeGlobal 沿用 `KNOWLEDGE_RECALL_*`；角色条目按改造前池口径保留
   * - 开关开但无标签：按 A–E 口径不把全库带进推荐，回落原 updated_at 兜底
   */
  private async loadPoolCandidates(
    authorId: string,
    workId: string,
    ctx: RecommendContext
  ): Promise<ScoringCandidate[]> {
    const tags = [...new Set([...ctx.work_tags, ...ctx.chapter_tags])];
    if (tags.length > 0 && (await this.resolveLayeredRecall(authorId, workId))) {
      try {
        const { hits } = await this.recall.recall({
          authorId,
          workId,
          scope: 'work_then_global',
          tags,
          include_meta: true,
          // 推荐候选池沿用改造前口径：角色条目参与推荐打分（ContextPort 才需要排除）
          include_character_entries: true,
          options: {
            maxCandidates: env.KNOWLEDGE_RECALL_MAX_CANDIDATES,
            workTagLimit: env.KNOWLEDGE_RECALL_WORK_TAG_LIMIT,
            preferWorkRatio: env.KNOWLEDGE_RECALL_PREFER_WORK_RATIO,
            includeGlobal: env.KNOWLEDGE_RECALL_INCLUDE_GLOBAL
          }
        });
        return hits.map((hit) => ({
          id: hit.id,
          kind: 'entry' as const,
          type: hit.entry_type,
          title: hit.title,
          preview: (hit.search_text ?? '').slice(0, 200),
          tags: hit.tags ?? [],
          updatedAt: hit.updated_at
        }));
      } catch (error) {
        // fail-open：分层召回异常不阻断推荐，回落到改造前的 updated_at 取满
        this.logger.warn(`[m-rec-1] layered pool recall failed, fallback to updated_at: ${(error as Error).message}`);
      }
    }
    return this.loadPoolCandidatesByUpdatedAt(authorId, workId);
  }

  /** 分层软召回开关：运行态（按作者/作品）> env；关闭即原路径 */
  private async resolveLayeredRecall(authorId: string, workId: string): Promise<boolean> {
    if (this.runtimeFlags) {
      return this.runtimeFlags.isEnabled('KNOWLEDGE_RECALL_LAYERED', { authorId, workId });
    }
    return env.KNOWLEDGE_RECALL_LAYERED;
  }

  /** 改造前口径：work / global 两池各按 updated_at 取满（开关关闭与无标签兜底） */
  private async loadPoolCandidatesByUpdatedAt(
    authorId: string,
    workId: string
  ): Promise<ScoringCandidate[]> {
    const workLimit = Math.floor(RECOMMEND_POOL_SOFT_CAP * RECOMMEND_WORK_POOL_RATIO);
    const globalLimit = RECOMMEND_POOL_SOFT_CAP - workLimit;

    // work pool
    const workEntries = await this.dataSource.query(
      `SELECT e.id, e.entry_type AS type, e.title, e.search_text AS preview,
              e.updated_at, e.library_scope,
              COALESCE(
                array_agg(t.slug) FILTER (WHERE t.slug IS NOT NULL),
                '{}'
              ) AS tags
       FROM knowledge_entries e
       LEFT JOIN knowledge_entry_tags et ON et.entry_id = e.id
       LEFT JOIN knowledge_tags t ON t.id = et.tag_id
       WHERE e.library_scope = 'work' AND e.work_id = $1 AND e.deleted_at IS NULL
       GROUP BY e.id
       ORDER BY e.updated_at DESC
       LIMIT $2`,
      [workId, workLimit]
    );

    // global pool
    const globalEntries = await this.dataSource.query(
      `SELECT e.id, e.entry_type AS type, e.title, e.search_text AS preview,
              e.updated_at, e.library_scope,
              COALESCE(
                array_agg(t.slug) FILTER (WHERE t.slug IS NOT NULL),
                '{}'
              ) AS tags
       FROM knowledge_entries e
       LEFT JOIN knowledge_entry_tags et ON et.entry_id = e.id
       LEFT JOIN knowledge_tags t ON t.id = et.tag_id
       WHERE e.library_scope = 'global' AND e.owner_id = $1 AND e.deleted_at IS NULL
       GROUP BY e.id
       ORDER BY e.updated_at DESC
       LIMIT $2`,
      [authorId, globalLimit]
    );

    return [...workEntries, ...globalEntries].map((row: Record<string, unknown>) => ({
      id: row.id as string,
      kind: 'entry' as const,
      type: row.type as string,
      title: row.title as string,
      preview: (row.preview as string ?? '').slice(0, 200),
      tags: row.tags as string[],
      updatedAt: row.updated_at instanceof Date
        ? (row.updated_at as Date).toISOString()
        : String(row.updated_at)
    }));
  }

  /**
   * 合并候选：一跳 hard 优先，按 id 去重
   */
  private mergeCandidates(
    oneHop: OneHopCandidate[],
    pool: ScoringCandidate[]
  ): ScoringCandidate[] {
    const seen = new Set<string>();
    const result: ScoringCandidate[] = [];

    // 一跳 hard 候选优先
    for (const c of oneHop) {
      if (seen.has(c.id)) continue;
      seen.add(c.id);
      result.push({
        id: c.id,
        kind: c.kind,
        type: c.type,
        title: c.title,
        preview: c.preview,
        graph: c.graph,
        viaCharacterId: c.via_character_id,
        viaCharacterName: c.via_character_name,
        ...(c.relation_type != null ? { relationType: c.relation_type } : {})
      });
    }

    // pool 候选（去重）
    for (const c of pool) {
      if (seen.has(c.id)) continue;
      seen.add(c.id);
      result.push(c);
    }

    return result;
  }

  /** ScoredRecommendation → RecommendItem（响应格式） */
  private toResponseItem(item: import('./scoring.service').ScoredRecommendation): import('@storyforge/contracts').RecommendItem {
    return {
      id: item.id,
      kind: item.kind as 'entry' | 'character',
      type: item.type,
      title: item.title,
      preview: item.preview,
      score: item.score,
      reason: item.reason,
      reason_detail: {
        primary: item.reason_detail.primary,
        signals: item.reason_detail.signals.map((s) => ({
          key: s.key as import('@storyforge/contracts').RecommendSignalKey,
          label: s.label,
          weight: s.value
        }))
      },
      actions: item.actions as import('@storyforge/contracts').RecommendAction[],
      in_generation: item.in_generation,
      downranked: item.downranked
    };
  }
}
