import { relationClassOf, relationPriorityRank } from './relation-classification';
import type { SubgraphRelationSource, SubgraphSourceData } from './source-loader.service';

// D-9 第二段：策略 C（成对路径）纯函数 BFS（零迁移）
// 真源：docs/01-产品与设计/子图图谱-卷S2-注入流水线.md §3.3、
//       docs/04-功能交付档案/M3c-7-子图注入/02-技术方案.md §4.2
// 口径：
// - a、b 两名焦点之间取最短路径（无向遍历，任意关系类型都可走）；无路径即两点无边
// - 多条等长路径时按「关系优先级 P0→P3 → 关系 id → 对端角色 id」稳定择一（D13）
// - 两端各补最多 2 条 P0/P1 硬关系，避免图里只剩路径中间人
// 纯函数：只读 T02 快照，不查库、不写库、不读开关。

/** 两端附加硬关系上限（技术方案 §4.2：两端各 ≤2 条 P0/P1 边） */
export const PAIR_ENDPOINT_HARD_LIMIT = 2;

/** 一条邻接边：关系行 + 对端角色 + 优先级序号（排序用） */
export interface PairIncident {
  relation: SubgraphRelationSource;
  other_id: string;
  priority_rank: number;
}

/** 成对路径结果 */
export interface PairPath {
  /** a→b 的节点链；无路径时为 [a, b] */
  node_ids: string[];
  /** 路径上每一跳选中的关系；无路径为空 */
  edges: SubgraphRelationSource[];
  /** 是否连通 */
  connected: boolean;
}

/**
 * 两点最短路径（BFS）。
 * 端点不在快照内时返回空结果，由调用方按 no_seed 处理。
 */
export function findShortestPairPath(
  source: SubgraphSourceData,
  fromId: string,
  toId: string
): PairPath {
  if (!source.characterById.has(fromId) || !source.characterById.has(toId)) {
    return { node_ids: [], edges: [], connected: false };
  }
  if (fromId === toId) {
    return { node_ids: [fromId], edges: [], connected: true };
  }

  const queue: string[] = [fromId];
  let head = 0;
  const visited = new Set<string>([fromId]);
  const parent = new Map<string, { parent_id: string; relation: SubgraphRelationSource }>();

  while (head < queue.length) {
    const currentId = queue[head++]!;
    for (const incident of sortedIncidents(source, currentId)) {
      if (visited.has(incident.other_id)) continue;
      visited.add(incident.other_id);
      parent.set(incident.other_id, { parent_id: currentId, relation: incident.relation });
      if (incident.other_id === toId) return reconstruct(parent, fromId, toId);
      queue.push(incident.other_id);
    }
  }

  // 无路径：仅两点无边（技术方案 §4.2）
  return { node_ids: [fromId, toId], edges: [], connected: false };
}

/**
 * 端点附加硬边：只取 P0/P1，且对端不在当前图内（避免只重复已有路径边）。
 * 按同一稳定顺序取前 limit 条。
 */
export function endpointHardEdges(
  source: SubgraphSourceData,
  characterId: string,
  includedNodeIds: ReadonlySet<string>,
  limit: number = PAIR_ENDPOINT_HARD_LIMIT
): PairIncident[] {
  const result: PairIncident[] = [];
  for (const incident of sortedIncidents(source, characterId)) {
    if (result.length >= limit) break;
    if (incident.priority_rank > 1) continue;
    if (includedNodeIds.has(incident.other_id)) continue;
    result.push(incident);
  }
  return result;
}

/** 角色的邻接边，按「优先级序号 → 关系 id → 对端角色 id」稳定排序（D13） */
function sortedIncidents(source: SubgraphSourceData, characterId: string): PairIncident[] {
  const incidents: PairIncident[] = [];
  for (const relation of source.relationsByCharacter.get(characterId) ?? []) {
    if (relation.source_id === relation.target_id) continue;
    const otherId = relation.source_id === characterId ? relation.target_id : relation.source_id;
    if (!source.characterById.has(otherId)) continue;
    const { priority } = relationClassOf(relation.type_code, relation.group_key);
    incidents.push({
      relation,
      other_id: otherId,
      priority_rank: relationPriorityRank(priority)
    });
  }
  incidents.sort(
    (left, right) =>
      left.priority_rank - right.priority_rank ||
      left.relation.id.localeCompare(right.relation.id) ||
      left.other_id.localeCompare(right.other_id)
  );
  return incidents;
}

/** 沿 parent 链回溯 a→b 的节点与逐跳关系 */
function reconstruct(
  parent: Map<string, { parent_id: string; relation: SubgraphRelationSource }>,
  fromId: string,
  toId: string
): PairPath {
  const nodeIds: string[] = [];
  const edges: SubgraphRelationSource[] = [];
  let currentId = toId;
  while (currentId !== fromId) {
    nodeIds.push(currentId);
    const step = parent.get(currentId);
    if (!step) return { node_ids: [fromId, toId], edges: [], connected: false };
    edges.push(step.relation);
    currentId = step.parent_id;
  }
  nodeIds.push(fromId);
  nodeIds.reverse();
  edges.reverse();
  return { node_ids: nodeIds, edges, connected: true };
}
