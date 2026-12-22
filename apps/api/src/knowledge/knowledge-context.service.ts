// 知识上下文 ContextPort（接口契约 §5.7.1，步 1「最小闭环」）
//
// 职责：按作者归属取数，组装 subgraph_block / reference_blocks / setting_cards / meta。
// - reference_blocks 复用 knowledge-injection.service.ts 的预算降级（planKnowledgeInjection）：
//   同口径（单条摘要 400 字、数量/字符预算、超预算先丢 retrieve 再截断 extra/pin）。
// - subgraph_block 走子图 Facade（SubgraphService），失败/超时 fail-open 置 null 并记 partial_errors。
// - 纯只读：不写 L0、不改条目；软失败一律不升 5xx（§5.7.1 不变量）。
// - 整体软超时 150ms：超时返回已凑齐部分 + meta.truncated=true，不阻断写作。
//
// 边界：本步不做库务 Job（§5.7.2+ 属步 2/3），不做 entry→character 映射（同属挂载配置），
// 焦点 id 原样交给子图 Facade，解析不到即空子图（D07 no_seed）。
import { ForbiddenException, Inject, Injectable, Logger, Optional } from '@nestjs/common';
import type Redis from 'ioredis';
import { DataSource } from 'typeorm';
import {
  KNOWLEDGE_CONTEXT_TIMEOUT_MS,
  knowledgeContextResultSchema,
  mapKnowledgeContextSubgraphTaskType,
  resolveKnowledgeContextBudget,
  resolveKnowledgeContextScope,
  type KnowledgeContextPartialError,
  type KnowledgeContextReferenceBlock,
  type KnowledgeContextReferenceSource,
  type KnowledgeContextRequest,
  type KnowledgeContextResult,
  type KnowledgeContextSettingCard,
  type KnowledgeContextScope,
  type SubgraphRequest
} from '@storyforge/contracts';
import { WorkEntity } from '../database/work.entity';
import { env } from '../config/env';
import { RuntimeFlagsService } from '../runtime-flags/runtime-flags.service';
import { KnowledgeRecallService } from './knowledge-recall.service';
import {
  KNOWLEDGE_CONTEXT_RATE_LIMITER,
  KNOWLEDGE_CONTEXT_RATE_WINDOW_SECONDS,
  knowledgeContextRateLimitException,
  resolveKnowledgeContextRateLimit,
  tryAcquireKnowledgeContextRateLimit
} from './knowledge-context-rate-limit';
import {
  normalizeInjectionExcerpt,
  planKnowledgeInjection,
  type KnowledgeInjectionCandidate
} from './knowledge-injection.service';

/** 作品不存在/非本人：§5.7.1 明确 403 无权限（按冻结契约落，不用 404 隐藏口径） */
export const KNOWLEDGE_CONTEXT_FORBIDDEN = 'KNOWLEDGE_CONTEXT_FORBIDDEN';

/** 子图端口：包一层 Facade，避免知识库模块静态依赖 CharacterModule（防模块环） */
export const KNOWLEDGE_SUBGRAPH_PORT = Symbol('KNOWLEDGE_SUBGRAPH_PORT');

export interface KnowledgeSubgraphPort {
  build(
    authorId: string,
    workId: string,
    request: SubgraphRequest
  ): Promise<{ rendered: string; nodes: { character_id: string }[]; meta?: { reasons?: string[] } }>;
}

/** 设定类短卡的类型白名单（§5.7.1「设定类短卡」） */
const SETTING_CARD_TYPES = new Set(['setting', 'plot_template', 'technique', 'timeline']);

/** 句子切分：中文句末 + 换行（纯函数） */
const SENTENCE_SEPARATOR = /[。！？；\n]+/;

/** 单条设定卡短句上限 */
const SETTING_CARD_BULLET_MAX = 80;

/** 检索候选行（scope 内可见、非角色、未删除） */
interface RetrieveRow {
  id: string;
  title: string;
  entry_type: string;
  original_text: string;
  updated_at: Date;
  pinned: boolean;
  tag_hits: number;
}

export interface KnowledgeContextServiceOptions {
  /** 整体软超时（毫秒），缺省 150ms（§5.7.1）；测试注入更短值验证超时路径 */
  timeoutMs?: number;
  /** 作者级配额（次/窗口），缺省 env KNOWLEDGE_CONTEXT_RATE_LIMIT_PER_MINUTE；0 = 关闭 */
  rateLimitPerMinute?: number;
  /** 固定窗口秒数，缺省 60；测试注入更短窗口验证恢复路径 */
  rateLimitWindowSeconds?: number;
  /** 分层软召回 A–E 开关覆盖（测试用）；缺省按运行态开关 / env KNOWLEDGE_RECALL_LAYERED */
  layeredRecall?: boolean;
}

/**
 * 设定类短卡（纯函数）：取摘要前三句，单句截到 80 字；无有效短句不产出卡片。
 */
export function buildSettingCards(
  refs: { entry_id: string; title: string; entry_type: string; excerpt: string }[]
): KnowledgeContextSettingCard[] {
  const cards: KnowledgeContextSettingCard[] = [];
  for (const ref of refs) {
    if (!SETTING_CARD_TYPES.has(ref.entry_type)) continue;
    const bullets = ref.excerpt
      .split(SENTENCE_SEPARATOR)
      .map((line) => line.trim())
      .filter((line) => line.length > 0)
      .slice(0, 3)
      .map((line) => line.slice(0, SETTING_CARD_BULLET_MAX));
    if (bullets.length === 0) continue;
    cards.push({ entry_id: ref.entry_id, title: ref.title, bullets });
  }
  return cards;
}

/** 字符估算：子图块 + 各参考条（标题 + 摘要），与注入预算同口径 */
export function estimateContextChars(
  subgraphBlock: string | null,
  blocks: { title: string; snippet: string }[]
): number {
  const subgraphChars = subgraphBlock ? subgraphBlock.length : 0;
  return blocks.reduce((sum, block) => sum + block.title.length + block.snippet.length, subgraphChars);
}

/** LIKE 通配符转义（query_text 来自用户，按字面匹配） */
function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, (match) => `\\${match}`);
}

@Injectable()
export class KnowledgeContextService {
  private readonly logger = new Logger(KnowledgeContextService.name);
  private readonly timeoutMs: number;
  private readonly rateLimitPerMinute: number;
  private readonly rateLimitWindowSeconds: number;
  private readonly recall: KnowledgeRecallService;

  constructor(
    @Inject(DataSource) private readonly dataSource: DataSource,
    @Inject(KNOWLEDGE_SUBGRAPH_PORT) private readonly subgraph: KnowledgeSubgraphPort,
    private readonly options: KnowledgeContextServiceOptions = {},
    /** 作者级限流 Redis 客户端（KnowledgeModule 装配；缺省/不可达时降级放行） */
    @Optional()
    @Inject(KNOWLEDGE_CONTEXT_RATE_LIMITER)
    private readonly rateLimiter: Redis | null = null,
    /** 分层软召回 A–E（缺省按 DataSource 现建，保持单测直接 new 的可用性） */
    @Optional()
    @Inject(KnowledgeRecallService)
    recall: KnowledgeRecallService | null = null,
    /** 运行态开关（KNOWLEDGE_RECALL_LAYERED）；缺省回落 env */
    @Optional()
    @Inject(RuntimeFlagsService)
    private readonly runtimeFlags: RuntimeFlagsService | null = null
  ) {
    this.timeoutMs = options.timeoutMs ?? KNOWLEDGE_CONTEXT_TIMEOUT_MS;
    this.rateLimitPerMinute = resolveKnowledgeContextRateLimit(
      options.rateLimitPerMinute ?? env.KNOWLEDGE_CONTEXT_RATE_LIMIT_PER_MINUTE
    );
    this.rateLimitWindowSeconds = options.rateLimitWindowSeconds ?? KNOWLEDGE_CONTEXT_RATE_WINDOW_SECONDS;
    this.recall = recall ?? new KnowledgeRecallService(dataSource);
  }

  /**
   * 章节生成链路（P0-3）：进程内自调同一组装实现，fail-open。
   * - `KNOWLEDGE_INJECTION` 关闭：直接返回 null（零查询、零行为变化，与改造前一致）；
   * - 任何失败（限流 429 / 归属 403 / DB 异常 / 组装异常）：记 warn 并返回 null，不阻断生成；
   * - 成功：返回完整 `KnowledgeContextResult`，由调用方映射为提示块（partial_errors 只记日志）。
   */
  async resolveForGeneration(
    authorId: string,
    workId: string,
    request: KnowledgeContextRequest
  ): Promise<KnowledgeContextResult | null> {
    if (!env.KNOWLEDGE_INJECTION) return null;
    try {
      return await this.assemble(authorId, request);
    } catch (error) {
      this.logger.warn(
        `ContextPort 组装失败（fail-open，不阻断生成）：work=${workId} ${
          error instanceof Error ? error.message : String(error)
        }`
      );
      return null;
    }
  }

  /** POST /api/knowledge/context：按作者归属组装知识上下文（只读） */
  async assemble(authorId: string, request: KnowledgeContextRequest): Promise<KnowledgeContextResult> {
    // 作者级配额判定先于任何取数：超限直接 429，不消耗数据库查询
    await this.assertRateLimit(authorId);
    const workId = request.work_id ?? null;
    if (workId) await this.assertWorkOwned(authorId, workId);

    const scope = resolveKnowledgeContextScope(request);
    const budget = resolveKnowledgeContextBudget(request);
    const deadline = Date.now() + this.timeoutMs;
    const partialErrors: KnowledgeContextPartialError[] = [];

    const { blocks, truncatedByBudget } = await this.collectReferenceBlocks(
      authorId,
      workId,
      scope,
      request,
      budget,
      deadline,
      partialErrors
    );
    const subgraph = await this.buildSubgraphBlock(authorId, workId, request, partialErrors, deadline);

    const settingCards = buildSettingCards(
      blocks.map((block) => ({
        entry_id: block.entry_id,
        title: block.title,
        entry_type: block.type,
        excerpt: block.snippet
      }))
    );

    return knowledgeContextResultSchema.parse({
      subgraph_block: subgraph.block,
      reference_blocks: blocks,
      ...(settingCards.length > 0 ? { setting_cards: settingCards.slice(0, 5) } : {}),
      meta: {
        entry_ids: blocks.map((block) => block.entry_id),
        ...(subgraph.nodeIds.length > 0 ? { node_ids: subgraph.nodeIds.slice(0, 8) } : {}),
        truncated: truncatedByBudget || subgraph.truncated,
        chars: estimateContextChars(subgraph.block, blocks),
        scope_used: scope,
        ...(partialErrors.length > 0 ? { partial_errors: partialErrors.slice(0, 5) } : {})
      }
    });
  }

  /** 作者级固定窗口限流（Redis）；0 = 关闭，Redis 不可达降级放行（可用性优先） */
  private async assertRateLimit(authorId: string): Promise<void> {
    if (this.rateLimitPerMinute <= 0) return;
    const { allowed, retryAfterSeconds } = await tryAcquireKnowledgeContextRateLimit(
      this.rateLimiter,
      authorId,
      {
        max: this.rateLimitPerMinute,
        windowSeconds: this.rateLimitWindowSeconds,
        logger: this.logger
      }
    );
    if (!allowed) {
      throw knowledgeContextRateLimitException(
        retryAfterSeconds,
        this.rateLimitPerMinute,
        this.rateLimitWindowSeconds
      );
    }
  }

  private async assertWorkOwned(authorId: string, workId: string): Promise<void> {
    const work = await this.dataSource.getRepository(WorkEntity).findOneBy({ id: workId });
    if (!work || work.author_id !== authorId) {
      throw new ForbiddenException({
        code: KNOWLEDGE_CONTEXT_FORBIDDEN,
        message: '无权访问该作品的知识上下文'
      });
    }
  }

  /**
   * 参考素材：extra（显式带入）→ pin（置顶）→ retrieve（query/tag 召回）。
   * 预算降级复用 planKnowledgeInjection：extra/pin 视同 manual 高优先，retrieve 视同 recommend 先丢。
   */
  private async collectReferenceBlocks(
    authorId: string,
    workId: string | null,
    scope: KnowledgeContextScope,
    request: KnowledgeContextRequest,
    budget: { maxChars: number; maxEntries: number },
    deadline: number,
    partialErrors: KnowledgeContextPartialError[]
  ): Promise<{ blocks: KnowledgeContextReferenceBlock[]; truncatedByBudget: boolean }> {
    const excluded = new Set<string>();
    const sources = new Map<string, KnowledgeContextReferenceSource>();
    const candidates: KnowledgeInjectionCandidate[] = [];

    // 1) extra：显式带入（不可见/已删静默丢弃，不泄露存在性）
    const extraEntries = await this.loadEntries(authorId, workId, scope, request.extra_entry_ids);
    for (const entry of extraEntries) {
      candidates.push({
        entry_id: entry.id,
        title: entry.title,
        entry_type: entry.entry_type,
        original_text: entry.original_text,
        updated_at: entry.updated_at,
        source: 'manual'
      });
      sources.set(entry.id, 'extra');
      excluded.add(entry.id);
    }

    // 2) 置顶 + 召回：分层软召回开启时 A–E 五档取数（每层带原因与分数），关闭时沿用单档 SQL
    const layered = await this.resolveLayeredRecall(authorId, workId);
    let retrievedTruncated = false;
    if (layered) {
      const pinned = await this.withDeadline(
        this.retrievePinned(authorId, workId, scope, budget, excluded),
        deadline
      ).catch((error: unknown) => {
        partialErrors.push(error instanceof ContextTimeoutError ? 'retrieve_timeout' : 'retrieve_error');
        return { rows: [] as RetrieveRow[], truncated: false };
      });
      for (const row of pinned.rows) {
        candidates.push({
          entry_id: row.id,
          title: row.title,
          entry_type: row.entry_type,
          original_text: row.original_text,
          updated_at: row.updated_at,
          source: 'manual'
        });
        sources.set(row.id, 'pin');
        excluded.add(row.id);
      }
      retrievedTruncated = retrievedTruncated || pinned.truncated;

      // 无 query/标签时不跑 A–E：避免「近 30 天更新」把整库带进上下文（不制造噪声）
      const contextTags = this.contextTags(request);
      const hasQuery = (request.query_text?.trim() ?? '').length > 0;
      if (contextTags.length > 0 || hasQuery) {
        const recall = await this.withDeadline(
          this.recall.recall({
            authorId,
            workId,
            scope,
            tags: contextTags,
            excluded: [...excluded],
            // A–E 参数可由 env 覆盖（卷 F §3.4），未配置时用契约默认值
            options: {
              maxCandidates: env.KNOWLEDGE_RECALL_MAX_CANDIDATES,
              workTagLimit: env.KNOWLEDGE_RECALL_WORK_TAG_LIMIT,
              preferWorkRatio: env.KNOWLEDGE_RECALL_PREFER_WORK_RATIO,
              includeGlobal: env.KNOWLEDGE_RECALL_INCLUDE_GLOBAL
            }
          }),
          deadline
        ).catch((error: unknown) => {
          partialErrors.push(error instanceof ContextTimeoutError ? 'retrieve_timeout' : 'retrieve_error');
          return null;
        });
        if (recall) {
          for (const hit of recall.hits) {
            candidates.push({
              entry_id: hit.id,
              title: hit.title,
              entry_type: hit.entry_type,
              original_text: hit.original_text,
              updated_at: new Date(hit.updated_at),
              source: 'recommend',
              // 分层分数进入注入排序（同源 recommend 之间高分优先），仅内部使用、不进 Prompt
              priority: hit.score
            });
            sources.set(hit.id, 'retrieve');
          }
          retrievedTruncated = retrievedTruncated || recall.meta.truncated;
          this.logger.debug(
            `ContextPort 分层召回：work=${workId ?? '-'} scope=${scope} ` +
              `A=${recall.meta.tiers.A} B=${recall.meta.tiers.B} C=${recall.meta.tiers.C} ` +
              `D=${recall.meta.tiers.D} E=${recall.meta.tiers.E} selected=${recall.hits.length} ` +
              `truncated=${recall.meta.truncated}`
          );
        }
      }
    } else {
      const retrieved = await this.withDeadline(
        this.retrieve(authorId, workId, scope, request, budget, excluded),
        deadline
      ).catch((error: unknown) => {
        partialErrors.push(error instanceof ContextTimeoutError ? 'retrieve_timeout' : 'retrieve_error');
        return { rows: [] as RetrieveRow[], truncated: false };
      });
      for (const row of retrieved.rows) {
        const source: KnowledgeContextReferenceSource = row.pinned ? 'pin' : 'retrieve';
        candidates.push({
          entry_id: row.id,
          title: row.title,
          entry_type: row.entry_type,
          original_text: row.original_text,
          updated_at: row.updated_at,
          source: source === 'pin' ? 'manual' : 'recommend'
        });
        sources.set(row.id, source);
        excluded.add(row.id);
      }
      retrievedTruncated = retrieved.truncated;
    }

    const planned = planKnowledgeInjection(candidates, {
      maxEntries: budget.maxEntries,
      maxChars: budget.maxChars
    });

    const fullExcerptById = new Map(
      candidates.map((candidate) => [candidate.entry_id, normalizeInjectionExcerpt(candidate.original_text)])
    );
    const excerptTruncated = planned.refs.some(
      (ref) => ref.excerpt.length < (fullExcerptById.get(ref.entry_id)?.length ?? 0)
    );

    const blocks: KnowledgeContextReferenceBlock[] = planned.refs.map((ref) => ({
      entry_id: ref.entry_id,
      title: ref.title,
      type: ref.entry_type,
      snippet: ref.excerpt,
      source: sources.get(ref.entry_id) ?? 'retrieve'
    }));

    return {
      blocks,
      truncatedByBudget: planned.dropped_entry_ids.length > 0 || excerptTruncated || retrievedTruncated
    };
  }

  /** 上下文标签：`tag_filter.tags ∪ extra_context_tags`（A/D 层输入） */
  private contextTags(request: KnowledgeContextRequest): string[] {
    return [...new Set([...(request.tag_filter?.tags ?? []), ...request.extra_context_tags])];
  }

  /**
   * 分层软召回开关：显式选项 > 运行态开关（按作者/作品）> env。
   * 关闭态与改造前完全一致（单档 SQL、无额外查询）。
   */
  private async resolveLayeredRecall(authorId: string, workId: string | null): Promise<boolean> {
    if (this.options.layeredRecall !== undefined) return this.options.layeredRecall;
    if (this.runtimeFlags) {
      return this.runtimeFlags.isEnabled('KNOWLEDGE_RECALL_LAYERED', {
        authorId,
        ...(workId ? { workId } : {})
      });
    }
    return env.KNOWLEDGE_RECALL_LAYERED;
  }

  /** 置顶条目（硬召回）：不受分层开关影响，始终不进 A–E 去重池 */
  private async retrievePinned(
    authorId: string,
    workId: string | null,
    scope: KnowledgeContextScope,
    budget: { maxChars: number; maxEntries: number },
    excluded: Set<string>
  ): Promise<{ rows: RetrieveRow[]; truncated: boolean }> {
    const limit = budget.maxEntries * 3;
    const rows = (await this.dataSource.query(
      `SELECT e.id, e.title, e.entry_type, e.original_text, e.updated_at, e.pinned, 0::int AS tag_hits
         FROM knowledge_entries e
        WHERE e.deleted_at IS NULL
          AND ${this.scopeSql(scope)}
          AND e.entry_type <> 'character'
          AND e.pinned = true
          AND e.id <> ALL($3::uuid[])
        ORDER BY e.updated_at DESC, e.id ASC
        LIMIT $4`,
      [authorId, workId, [...excluded], limit]
    )) as RetrieveRow[];
    return { rows, truncated: rows.length >= limit };
  }

  /**
   * 召回：无 query/标签时只取置顶（不制造噪声）；有信号时按「置顶 > 标签命中 > 更新时间」排序。
   * 角色类条目排除（已在 subgraph_block 展开，§5.7.1 去重不变量）。
   */
  private async retrieve(
    authorId: string,
    workId: string | null,
    scope: KnowledgeContextScope,
    request: KnowledgeContextRequest,
    budget: { maxChars: number; maxEntries: number },
    excluded: Set<string>
  ): Promise<{ rows: RetrieveRow[]; truncated: boolean }> {
    const tags = [...new Set([...(request.tag_filter?.tags ?? []), ...request.extra_context_tags])];
    const query = request.query_text?.trim() ?? '';
    const params: unknown[] = [authorId, workId];

    let tagParamIndex: number | null = null;
    if (tags.length > 0) {
      params.push(tags);
      tagParamIndex = params.length;
    }
    let queryParamIndex: number | null = null;
    if (query.length > 0) {
      params.push(`%${escapeLike(query)}%`);
      queryParamIndex = params.length;
    }
    params.push([...excluded]);
    const excludedParamIndex = params.length;
    const limit = budget.maxEntries * 3;
    params.push(limit);
    const limitParamIndex = params.length;

    const hitsJoin =
      tagParamIndex === null
        ? ''
        : `LEFT JOIN (
             SELECT et.entry_id, count(*) AS cnt
               FROM knowledge_entry_tags et
               JOIN knowledge_tags tg ON tg.id = et.tag_id
              WHERE tg.status = 'active' AND tg.name = ANY($${tagParamIndex}::text[])
              GROUP BY et.entry_id
           ) hits ON hits.entry_id = e.id`;
    const tagHits = tagParamIndex === null ? '0' : 'COALESCE(hits.cnt, 0)';
    const tagOrder = tagParamIndex === null ? '' : `COALESCE(hits.cnt, 0) DESC,`;
    const signals: string[] = ['e.pinned = true'];
    if (tagParamIndex !== null) {
      signals.push(`EXISTS (
        SELECT 1 FROM knowledge_entry_tags et2
          JOIN knowledge_tags tg2 ON tg2.id = et2.tag_id
         WHERE et2.entry_id = e.id AND tg2.status = 'active' AND tg2.name = ANY($${tagParamIndex}::text[])
      )`);
    }
    if (queryParamIndex !== null) signals.push(`e.search_text ILIKE $${queryParamIndex}`);

    const rows = (await this.dataSource.query(
      `SELECT e.id, e.title, e.entry_type, e.original_text, e.updated_at, e.pinned,
              ${tagHits}::int AS tag_hits
         FROM knowledge_entries e
         ${hitsJoin}
        WHERE e.deleted_at IS NULL
          AND ${this.scopeSql(scope)}
          AND e.entry_type <> 'character'
          AND NOT (e.id = ANY($${excludedParamIndex}::uuid[]))
          AND (${signals.join(' OR ')})
        ORDER BY e.pinned DESC, ${tagOrder} e.updated_at DESC
        LIMIT $${limitParamIndex}`,
      params
    )) as RetrieveRow[];

    return { rows, truncated: rows.length >= limit };
  }

  /**
   * scope 过滤（可见性对齐 knowledge-injection.service.ts）：
   * - 本人全局条目（visibility='global'）
   * - 本人当前作品的作品域条目
   * - 该作品已引用的条目（knowledge_work_refs）
   * global 只取第一类；work 只取后两类；work_then_global 取并集。
   */
  private scopeSql(scope: KnowledgeContextScope): string {
    const ownGlobal = `(e.owner_id = $1 AND e.library_scope = 'global' AND COALESCE(e.visibility, 'global') = 'global')`;
    const ownWork = `(e.owner_id = $1 AND e.library_scope = 'work' AND e.work_id = $2)`;
    const referenced = `(e.id IN (SELECT r.entry_id FROM knowledge_work_refs r WHERE r.work_id = $2 AND r.entry_id IS NOT NULL))`;
    if (scope === 'global') return ownGlobal;
    if (scope === 'work') return `(${ownWork} OR ${referenced})`;
    return `(${ownGlobal} OR ${ownWork} OR ${referenced})`;
  }

  /** 显式 id 载入：可见性同注入服务（跨作者/不可见/已删一律丢弃，不报错）；保持请求顺序 */
  private async loadEntries(
    authorId: string,
    workId: string | null,
    scope: KnowledgeContextScope,
    entryIds: string[]
  ): Promise<{ id: string; title: string; entry_type: string; original_text: string; updated_at: Date }[]> {
    const unique = [...new Set(entryIds)];
    if (unique.length === 0) return [];
    const rows = (await this.dataSource.query(
      `SELECT e.id, e.title, e.entry_type, e.original_text, e.updated_at
         FROM knowledge_entries e
        WHERE e.deleted_at IS NULL
          AND e.id = ANY($3::uuid[])
          AND ${this.scopeSql(scope)}`,
      [authorId, workId, unique]
    )) as { id: string; title: string; entry_type: string; original_text: string; updated_at: Date }[];
    const byId = new Map(rows.map((row) => [row.id, row]));
    return unique.map((id) => byId.get(id)).filter((row): row is (typeof rows)[number] => Boolean(row));
  }

  /** 子图块：无作品/无焦点/任务类型不入子图/Facade 关闭时均为 null，且不产生 partial_errors */
  private async buildSubgraphBlock(
    authorId: string,
    workId: string | null,
    request: KnowledgeContextRequest,
    partialErrors: KnowledgeContextPartialError[],
    deadline: number
  ): Promise<{ block: string | null; nodeIds: string[]; truncated: boolean }> {
    const subgraphTaskType = mapKnowledgeContextSubgraphTaskType(request.task_type);
    const focusIds = [...new Set([...request.focus_ids, ...request.extra_focus_ids, ...request.scene_ids])];
    if (!workId || !request.include_subgraph || !subgraphTaskType || focusIds.length === 0) {
      return { block: null, nodeIds: [], truncated: false };
    }
    const combinedTags = [...new Set([...(request.tag_filter?.tags ?? []), ...request.extra_context_tags])].slice(0, 20);
    const subgraphRequest: SubgraphRequest = {
      task_type: subgraphTaskType,
      focus_character_ids: focusIds.slice(0, 8),
      scene_node_ids: [],
      two_hop: false,
      // 知识库上下文通道不指定阵营：策略仍按任务类型映射（策略 D 由预览/任务请求显式触发）
      faction_names: [],
      // extras 已并入 focusIds（卷 F 第五部），此处不再重复计为附加种子
      extra_focus_ids: [],
      extra_entry_ids: [],
      ...(combinedTags.length > 0 || request.tag_filter
        ? {
            tag_filter: {
              tags: combinedTags,
              context_tags: [],
              ...(request.tag_filter?.mode ? { mode: request.tag_filter.mode } : {}),
              protect_hard_neighbors: request.tag_filter?.protect_hard_neighbors ?? true,
              boost_score: 50
            }
          }
        : {})
    };

    try {
      const result = await this.withDeadline(this.subgraph.build(authorId, workId, subgraphRequest), deadline);
      const rendered = result.rendered.trim();
      return {
        block: rendered.length > 0 ? rendered : null,
        nodeIds: result.nodes.map((node) => node.character_id),
        truncated: Boolean(result.meta?.reasons?.includes('truncated'))
      };
    } catch (error) {
      const timedOut = error instanceof ContextTimeoutError;
      partialErrors.push(timedOut ? 'subgraph_timeout' : 'subgraph_error');
      return { block: null, nodeIds: [], truncated: timedOut };
    }
  }

  /** 软超时：超时抛 ContextTimeoutError，由调用方转成 partial_errors（不阻断整体） */
  private async withDeadline<T>(promise: Promise<T>, deadline: number): Promise<T> {
    const remaining = deadline - Date.now();
    if (remaining <= 0) throw new ContextTimeoutError();
    let timer: NodeJS.Timeout | undefined;
    try {
      return await Promise.race([
        promise,
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new ContextTimeoutError()), remaining);
        })
      ]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }
}

/** 内部信号：整体软超时（不对外暴露 HTTP 语义） */
class ContextTimeoutError extends Error {
  constructor() {
    super('knowledge context deadline exceeded');
  }
}
