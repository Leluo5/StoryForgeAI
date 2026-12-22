// 知识检索分层软召回 A–E（卷 F §3.2 / §3.4）
//
// 职责：只做「取数」——一条 SQL 用 UNION ALL 表达五档（A–E），每档独立 LIMIT；
// 去重 / 打分 / 配额裁剪由 @storyforge/contracts 的纯函数完成，便于单测阈值边界。
//
// 边界（与 ContextPort 一致）：
// - 纯只读：只 SELECT，不写 L0、不改条目；
// - 作者隔离：work pool 要求 `owner_id = 作者 + library_scope='work' + work_id`（或该作品的 refs），
//   global pool 要求 `owner_id = 作者 + library_scope='global' + visibility='global'`；
// - 作品边界：work pool 由 workId 与 refs 收口，global pool 不含其他作品私有条目；
// - 去 N+1：调用是单条 SQL（不按行再查），标签命中用 CTE 一次聚合。
import { Inject, Injectable, Logger } from '@nestjs/common';
import { DataSource } from 'typeorm';
import {
  KNOWLEDGE_RECALL_CITABLE_TAGS,
  KNOWLEDGE_RECALL_GLOBAL_RECENT_DAYS,
  KNOWLEDGE_RECALL_WORK_RECENT_DAYS,
  mergeRecallRows,
  recallTierLimit,
  resolveKnowledgeRecallOptions,
  selectRecallCandidates,
  summarizeRecallTiers,
  type KnowledgeContextScope,
  type KnowledgeRecallHit,
  type KnowledgeRecallOptions,
  type KnowledgeRecallPool,
  type KnowledgeRecallRow,
  type KnowledgeRecallTier
} from '@storyforge/contracts';

/** 召回入参（由 ContextPort 组装：已做归属校验与预算解析） */
export interface KnowledgeRecallParams {
  authorId: string;
  workId: string | null;
  scope: KnowledgeContextScope;
  /** 上下文标签（`tag_filter.tags ∪ extra_context_tags`），A/D 层用 */
  tags: string[];
  /** 已带入 / 已置顶的条目 id，不再重复召回 */
  excluded?: string[];
  options?: KnowledgeRecallOptions;
  /**
   * 是否随召回返回候选元信息（tags slug / search_text）。
   * 默认 false：ContextPort 只需要正文摘录；推荐端点复用时置 true，避免二次查询。
   */
  include_meta?: boolean;
  /**
   * 是否把角色类条目（entry_type='character'）纳入候选。
   * 默认 false：ContextPort 与子图块按角色去重；推荐端点沿用改造前池口径（含角色）时置 true。
   */
  include_character_entries?: boolean;
}

export interface KnowledgeRecallMeta {
  /** 各层命中数（去重后按主档位计） */
  tiers: Record<KnowledgeRecallTier, number>;
  /** 各池去重后的候选数（配额裁剪前） */
  pool_sizes: Record<KnowledgeRecallPool, number>;
  /** 是否因 maxCandidates / includeGlobal 发生裁剪 */
  truncated: boolean;
  /** 实际生效参数（便于灰度观察） */
  options: {
    maxCandidates: number;
    workTagLimit: number;
    includeGlobal: boolean;
    preferWorkRatio: number;
  };
}

export interface KnowledgeRecallResult {
  hits: KnowledgeRecallHit[];
  meta: KnowledgeRecallMeta;
}

@Injectable()
export class KnowledgeRecallService {
  private readonly logger = new Logger(KnowledgeRecallService.name);

  constructor(@Inject(DataSource) private readonly dataSource: DataSource) {}

  /**
   * 分层召回：A work 标签交 / B work 近 30 天 / C work 可引用 / D global 标签交 / E global 近 14 天。
   * 无 workId（或 scope=global）跳过 A–C；scope=work 或 includeGlobal=false 跳过 D–E。
   */
  async recall(params: KnowledgeRecallParams): Promise<KnowledgeRecallResult> {
    const resolved = resolveKnowledgeRecallOptions(params.options);
    const tags = [...new Set((params.tags ?? []).map((tag) => tag.trim()).filter((tag) => tag.length > 0))];
    const excluded = [...new Set(params.excluded ?? [])];
    const workAllowed = params.workId !== null && params.scope !== 'global';
    const globalAllowed = resolved.includeGlobal && params.scope !== 'work';

    if (!workAllowed && !globalAllowed) {
      return {
        hits: [],
        meta: {
          tiers: summarizeRecallTiers([]),
          pool_sizes: { work: 0, global: 0 },
          truncated: false,
          options: this.publicOptions(resolved)
        }
      };
    }

    const rows = await this.queryTiers({
      ...params,
      tags,
      excluded,
      workAllowed,
      globalAllowed,
      workTagLimit: recallTierLimit('A', resolved),
      workRecentLimit: recallTierLimit('B', resolved),
      citableLimit: recallTierLimit('C', resolved),
      globalTagLimit: recallTierLimit('D', resolved),
      globalRecentLimit: recallTierLimit('E', resolved),
      includeMeta: params.include_meta === true,
      includeCharacterEntries: params.include_character_entries === true
    });

    const merged = mergeRecallRows(rows, { now: resolved.now });
    const selection = selectRecallCandidates(merged, params.options);
    const meta: KnowledgeRecallMeta = {
      tiers: summarizeRecallTiers(selection.hits),
      pool_sizes: {
        work: merged.filter((hit) => hit.pool === 'work').length,
        global: merged.filter((hit) => hit.pool === 'global').length
      },
      truncated: selection.truncated,
      options: this.publicOptions(resolved)
    };

    this.logger.debug(
      `[recall-layered] work=${params.workId ?? '-'} scope=${params.scope} tags=${tags.length} ` +
        `A=${meta.tiers.A} B=${meta.tiers.B} C=${meta.tiers.C} D=${meta.tiers.D} E=${meta.tiers.E} ` +
        `selected=${selection.hits.length}/${merged.length} truncated=${meta.truncated}`
    );

    return { hits: selection.hits, meta };
  }

  private publicOptions(resolved: ReturnType<typeof resolveKnowledgeRecallOptions>): KnowledgeRecallMeta['options'] {
    return {
      maxCandidates: resolved.maxCandidates,
      workTagLimit: resolved.workTagLimit,
      includeGlobal: resolved.includeGlobal,
      preferWorkRatio: resolved.preferWorkRatio
    };
  }

  /** 单条 SQL：五档 UNION ALL，各档独立 ORDER BY + LIMIT；标签命中与可引用判定各用一次 CTE 聚合 */
  private async queryTiers(input: {
    authorId: string;
    workId: string | null;
    tags: string[];
    excluded: string[];
    workAllowed: boolean;
    globalAllowed: boolean;
    workTagLimit: number;
    workRecentLimit: number;
    citableLimit: number;
    globalTagLimit: number;
    globalRecentLimit: number;
    includeMeta: boolean;
    includeCharacterEntries: boolean;
  }): Promise<KnowledgeRecallRow[]> {
    const values: unknown[] = [input.authorId, input.workId, input.tags, input.excluded, [...KNOWLEDGE_RECALL_CITABLE_TAGS]];
    const bind = (value: unknown): string => {
      values.push(value);
      return `$${values.length}`;
    };

    const branches: string[] = [];
    const branch = (tier: KnowledgeRecallTier, from: string, where: string, limit: number): string =>
      `(SELECT ${from}.id, ${from}.title, ${from}.entry_type, ${from}.original_text, ${from}.updated_at,
               ${from}.pinned, '${tier}'::text AS tier, ${tier === 'A' || tier === 'D' ? 'COALESCE(h.cnt, 0)' : '0'}::int AS tag_hits
          FROM ${from}
          ${tier === 'A' || tier === 'D' ? 'JOIN tag_hits h ON h.entry_id = ' + from + '.id' : ''}
          ${tier === 'C' ? 'JOIN citable_hits c ON c.entry_id = ' + from + '.id' : ''}
         WHERE ${from}.id <> ALL($4::uuid[])
           AND (${where})
         ORDER BY ${from}.updated_at DESC, ${from}.id ASC
         LIMIT ${bind(limit)})`;

    if (input.workAllowed && input.tags.length > 0) {
      branches.push(branch('A', 'work_pool', 'TRUE', input.workTagLimit));
    }
    if (input.workAllowed) {
      branches.push(
        branch('B', 'work_pool', `work_pool.updated_at >= now() - interval '${KNOWLEDGE_RECALL_WORK_RECENT_DAYS} days'`, input.workRecentLimit)
      );
      branches.push(branch('C', 'work_pool', 'TRUE', input.citableLimit));
    }
    if (input.globalAllowed && input.tags.length > 0) {
      branches.push(branch('D', 'global_pool', 'TRUE', input.globalTagLimit));
    }
    if (input.globalAllowed) {
      branches.push(
        branch('E', 'global_pool', `global_pool.updated_at >= now() - interval '${KNOWLEDGE_RECALL_GLOBAL_RECENT_DAYS} days'`, input.globalRecentLimit)
      );
    }
    if (branches.length === 0) return [];

    const characterFilter = input.includeCharacterEntries ? '' : "AND e.entry_type <> 'character'";
    const layeredCte = `
      layered AS (
        ${branches.join('\n        UNION ALL\n        ')}
      )`;
    const metaCte = input.includeMeta
      ? `,
      candidate_meta AS (
        SELECT l.id, e.search_text,
               COALESCE(array_agg(DISTINCT t.slug) FILTER (WHERE t.slug IS NOT NULL), '{}') AS tags
          FROM (SELECT DISTINCT id FROM layered) l
          JOIN knowledge_entries e ON e.id = l.id
          LEFT JOIN knowledge_entry_tags et ON et.entry_id = l.id
          LEFT JOIN knowledge_tags t ON t.id = et.tag_id
         GROUP BY l.id, e.search_text
      )`
      : '';
    const finalSelect = input.includeMeta
      ? `SELECT l.*, m.tags, m.search_text FROM layered l JOIN candidate_meta m ON m.id = l.id`
      : `SELECT * FROM layered`;

    const sql = `
      WITH tag_hits AS (
        SELECT et.entry_id, count(*)::int AS cnt
          FROM knowledge_entry_tags et
          JOIN knowledge_tags tg ON tg.id = et.tag_id
         WHERE tg.status = 'active' AND tg.name = ANY($3::text[])
         GROUP BY et.entry_id
      ),
      citable_hits AS (
        SELECT et.entry_id, count(*)::int AS cnt
          FROM knowledge_entry_tags et
          JOIN knowledge_tags tg ON tg.id = et.tag_id
         WHERE tg.status = 'active'
           AND (tg.name = ANY($5::text[]) OR tg.slug = ANY($5::text[]))
         GROUP BY et.entry_id
      ),
      work_pool AS (
        SELECT e.id, e.title, e.entry_type, e.original_text, e.updated_at, e.pinned
          FROM knowledge_entries e
         WHERE e.deleted_at IS NULL
           ${characterFilter}
           AND (
             (e.owner_id = $1 AND e.library_scope = 'work' AND e.work_id = $2)
             OR e.id IN (
               SELECT r.entry_id FROM knowledge_work_refs r
                WHERE r.work_id = $2 AND r.entry_id IS NOT NULL
             )
           )
      ),
      global_pool AS (
        SELECT e.id, e.title, e.entry_type, e.original_text, e.updated_at, e.pinned
          FROM knowledge_entries e
         WHERE e.deleted_at IS NULL
           ${characterFilter}
           AND e.owner_id = $1
           AND e.library_scope = 'global'
           AND COALESCE(e.visibility, 'global') = 'global'
      ),
      ${layeredCte}${metaCte}
      ${finalSelect}
    `;

    const rows = (await this.dataSource.query(sql, values)) as KnowledgeRecallRow[];
    return rows.map((row) => ({
      ...row,
      pinned: Boolean(row.pinned),
      tag_hits: Number(row.tag_hits) || 0,
      ...(row.tags ? { tags: (row.tags as string[]).filter((tag) => typeof tag === 'string') } : {}),
      ...(row.search_text !== undefined && row.search_text !== null
        ? { search_text: String(row.search_text) }
        : {})
    }));
  }
}
