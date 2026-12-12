import {
  SUBGRAPH_MAX_EDGES,
  SUBGRAPH_MAX_NODES,
  type SubgraphNode
} from '@storyforge/contracts';
import type { SubgraphDraft } from './expander';
import type { SubgraphSourceData } from './source-loader.service';

// M3c-7 T06 节点视图与截断（技术方案 §5、任务规划 T06、门禁 G3）
// - 节点视图只读快照字段：作品列 + RA-0 合并视图（覆盖 > 全局 > 作品列），不编造（D12）
// - profile_missing：身份/性格/语气全空 → 渲染为「name（未建档）」
// - 截断：先按分数取边（maxEdges 12），再移除只由被截断边引入的纯邻居；种子不删（maxNodes 8）
// - 标签加成只影响邻居去留顺序，不改变种子

const NAME_MAX = 60;
const IDENTITY_MAX = 80;
const PERSONALITY_MAX = 2000;
const SPEECH_STYLE_MAX = 20_000;
const MAX_TAGS = 20;

export interface BuildNodesParams {
  source: SubgraphSourceData;
  draft: SubgraphDraft;
}

/** 由快照与草稿生成渲染用节点视图（顺序沿用草稿 node_ids） */
export function buildNodes(params: BuildNodesParams): SubgraphNode[] {
  const seedSet = new Set(params.draft.seed_ids);
  const nodes: SubgraphNode[] = [];
  for (const characterId of params.draft.node_ids) {
    if (nodes.length >= SUBGRAPH_MAX_NODES) break;
    const character = params.source.characterById.get(characterId);
    if (!character) continue;
    // 合并视图：linked 且有全局档案时覆盖身份/性格/语气；detached 为空对象
    const merged = (params.source.profiles.get(characterId)?.merged ?? {}) as Record<string, unknown>;
    const name = clampText(merged.name ?? character.name, NAME_MAX) ?? character.name;
    const identity = clampText(merged.identity ?? character.identity, IDENTITY_MAX);
    const personality = clampText(merged.personality ?? character.personality, PERSONALITY_MAX) ?? '';
    const speechStyle = clampText(merged.speech_style, SPEECH_STYLE_MAX);
    nodes.push({
      character_id: characterId,
      name,
      identity,
      personality,
      speech_style: speechStyle,
      tags: (params.source.tagsByCharacter.get(characterId) ?? []).slice(0, MAX_TAGS),
      is_seed: seedSet.has(characterId),
      profile_missing: identity === null && personality === '' && speechStyle === null
    });
  }
  return nodes;
}

export interface TruncateDraftParams {
  draft: SubgraphDraft;
  /** 节点 → 标签加成；用于邻居去留顺序（无标签时留空） */
  nodeBoost?: Map<string, number>;
  maxNodes?: number;
  maxEdges?: number;
}

export interface TruncateDraftOutcome {
  draft: SubgraphDraft;
  dropped_edge_ids: string[];
  dropped_node_ids: string[];
  truncated: boolean;
}

/**
 * 按 maxEdges 取边、按剩余边收敛节点；种子无条件保留（技术方案 §5）。
 * 边已由 T04/T05 排好序（分数降序 + 边 id 升序），此处不再重排（D13）。
 */
export function truncateDraft(params: TruncateDraftParams): TruncateDraftOutcome {
  const maxNodes = params.maxNodes ?? SUBGRAPH_MAX_NODES;
  const maxEdges = params.maxEdges ?? SUBGRAPH_MAX_EDGES;
  const { draft } = params;
  const seedSet = new Set(draft.seed_ids);
  const boostOf = (characterId: string): number => params.nodeBoost?.get(characterId) ?? 0;

  const keptEdges = draft.edges.slice(0, maxEdges);
  const droppedEdgeIds = draft.edges.slice(maxEdges).map((edge) => edge.id);

  const incident = new Set<string>();
  for (const edge of keptEdges) {
    incident.add(edge.source_id);
    incident.add(edge.target_id);
  }

  const nodeIndex = new Map(draft.node_ids.map((id, index) => [id, index]));
  const seeds = draft.node_ids.filter((id) => seedSet.has(id)).slice(0, maxNodes);
  const neighborIds = draft.node_ids
    .filter((id) => !seedSet.has(id) && incident.has(id))
    .sort(
      (left, right) =>
        boostOf(right) - boostOf(left) ||
        (nodeIndex.get(left) ?? 0) - (nodeIndex.get(right) ?? 0)
    );
  const nodeIds = [...seeds, ...neighborIds].slice(0, maxNodes);
  const keptNodeSet = new Set(nodeIds);

  const finalEdges = keptEdges.filter(
    (edge) => keptNodeSet.has(edge.source_id) && keptNodeSet.has(edge.target_id)
  );
  const finalEdgeIds = new Set(finalEdges.map((edge) => edge.id));
  for (const edge of keptEdges) {
    if (!finalEdgeIds.has(edge.id)) droppedEdgeIds.push(edge.id);
  }
  const droppedNodeIds = draft.node_ids.filter((id) => !keptNodeSet.has(id));

  return {
    draft: { ...draft, node_ids: nodeIds, edges: finalEdges },
    dropped_edge_ids: droppedEdgeIds,
    dropped_node_ids: droppedNodeIds,
    truncated: droppedEdgeIds.length > 0 || droppedNodeIds.length > 0
  };
}

function clampText(value: unknown, max: number): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (trimmed.length === 0) return null;
  return trimmed.slice(0, max);
}
