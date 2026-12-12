import {
  SUBGRAPH_MAX_NODES,
  SUBGRAPH_TAG_BOOST_DEFAULT,
  type SubgraphTagFilter,
  type SubgraphTagMode
} from '@storyforge/contracts';
import { scoreRelation, type SubgraphDraft } from './expander';
import type { SubgraphSourceData } from './source-loader.service';

// M3c-7 T05 标签加权（技术方案 §4.3/§5、任务规划 T05、门禁 G2；设计：图谱子图的标签过滤设计 §三/§3.1/§3.2）
// 语义：
// - boost_only（注入默认）：不删节点，命中节点 +boost_score，边分数按 (boost(source)+boost(target))×0.5 重算
// - any / all 硬过滤：种子永久豁免；protect_hard_neighbors=true 时非种子硬邻居也豁免；
//   其余未命中节点删除，相关边一并删除
// - mode=none 或 effectiveTags 为空：完全 no-op（不产生 tag_hits，不改分数）
// - 标签缺失不阻断：无标签角色只是不加分（§八 失败与降级）
// - 类型量级 ×1000 压过标签：单节点 boost 上限 200，两端合计最多 +200 分，抬不动 P0（4000+）

/** 归一后的标签过滤参数 */
export interface ResolvedTagFilter {
  mode: SubgraphTagMode;
  /** effectiveTags = unique(tags ∪ context_tags) */
  tags: string[];
  protect_hard_neighbors: boolean;
  boost_score: number;
}

export interface TagHit {
  character_id: string;
  tags: string[];
}

export interface TagFilterOutcome {
  /** 标签处理后的草稿：节点可能被硬过滤，边分数已重算并重新排序 */
  draft: SubgraphDraft;
  /** 入图节点的命中标签，供 meta.tag_hits（≤ maxNodes） */
  tag_hits: TagHit[];
  /** 节点 → 加成（未命中为 0），供 T06 截断时优先保留加分节点 */
  node_boost: Map<string, number>;
  /** 被硬过滤删除的节点 id（boost_only 恒为空） */
  dropped_node_ids: string[];
}

/**
 * 归一标签过滤参数：tags 与 context_tags 合并去重；
 * mode 缺省时 tags 空取 none、非空取 boost_only（设计 §3.2）。
 */
export function resolveTagFilter(filter?: SubgraphTagFilter): ResolvedTagFilter {
  const tags = uniqueTags([...(filter?.tags ?? []), ...(filter?.context_tags ?? [])]);
  const mode: SubgraphTagMode = tags.length === 0 ? 'none' : filter?.mode ?? 'boost_only';
  return {
    mode,
    tags,
    protect_hard_neighbors: filter?.protect_hard_neighbors ?? true,
    boost_score: filter?.boost_score ?? SUBGRAPH_TAG_BOOST_DEFAULT
  };
}

/** 是否命中：all 需包含全部 wanted，any/boost_only 有交集即命中 */
export function isTagHit(nodeTags: readonly string[], filter: ResolvedTagFilter): boolean {
  if (filter.mode === 'none' || filter.tags.length === 0) return false;
  if (filter.mode === 'all') return filter.tags.every((tag) => nodeTags.includes(tag));
  return filter.tags.some((tag) => nodeTags.includes(tag));
}

/**
 * 对已扩展的草稿套用标签加成/硬过滤。
 * 边分数按技术方案 §5 公式重算（标签项 ×0.5），排序仍为「分数降序 → 边 id 升序」（D13）。
 * @param params.source T02 快照（提供 tagsByCharacter）
 * @param params.draft T04 扩展结果
 * @param params.filter 请求里的 tag_filter，缺省即 no-op
 * @param params.focusCharacterIds 用于重算时的焦点加成，需与 T04 一致
 */
export function applyTagFilter(params: {
  source: SubgraphSourceData;
  draft: SubgraphDraft;
  filter?: SubgraphTagFilter | undefined;
  focusCharacterIds: readonly string[];
}): TagFilterOutcome {
  const filter = resolveTagFilter(params.filter);
  const seedSet = new Set(params.draft.seed_ids);
  const nodeBoost = new Map<string, number>();
  const hits = new Map<string, string[]>();

  for (const characterId of params.draft.node_ids) {
    const nodeTags = params.source.tagsByCharacter.get(characterId) ?? [];
    const hit = isTagHit(nodeTags, filter);
    nodeBoost.set(characterId, hit ? filter.boost_score : 0);
    if (hit) hits.set(characterId, nodeTags.filter((tag) => filter.tags.includes(tag)).slice(0, 20));
  }

  const hardFilter = filter.mode === 'any' || filter.mode === 'all';
  const dropped: string[] = [];
  let nodeIds = params.draft.node_ids;
  if (hardFilter) {
    nodeIds = params.draft.node_ids.filter((characterId) => {
      if (seedSet.has(characterId)) return true;
      // 非种子节点全部来自 P0/P1 硬关系 1 跳，默认受保护（设计 §3.1）
      if (filter.protect_hard_neighbors) return true;
      if (hits.has(characterId)) return true;
      dropped.push(characterId);
      return false;
    });
  }

  const keptSet = new Set(nodeIds);
  const focus = new Set(params.focusCharacterIds);
  const edges = params.draft.edges
    .filter((edge) => keptSet.has(edge.source_id) && keptSet.has(edge.target_id))
    .map((edge) => ({
      ...edge,
      score: scoreRelation({
        relation: edge,
        priority: edge.priority,
        focusCharacterIds: focus,
        tagBoostSum: (nodeBoost.get(edge.source_id) ?? 0) + (nodeBoost.get(edge.target_id) ?? 0)
      })
    }))
    .sort((left, right) => right.score - left.score || left.id.localeCompare(right.id));

  const tagHits: TagHit[] = nodeIds
    .filter((characterId) => hits.has(characterId))
    .slice(0, SUBGRAPH_MAX_NODES)
    .map((characterId) => ({ character_id: characterId, tags: hits.get(characterId) ?? [] }));

  return {
    draft: { ...params.draft, node_ids: nodeIds, edges },
    tag_hits: tagHits,
    node_boost: nodeBoost,
    dropped_node_ids: dropped
  };
}

function uniqueTags(tags: readonly string[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const tag of tags) {
    const normalized = tag.trim();
    if (normalized.length === 0 || seen.has(normalized)) continue;
    seen.add(normalized);
    result.push(normalized);
  }
  return result;
}
