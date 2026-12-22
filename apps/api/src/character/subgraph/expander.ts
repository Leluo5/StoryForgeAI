import {
  SUBGRAPH_MAX_EDGES,
  SUBGRAPH_MAX_NODES,
  type SubgraphEdge,
  type SubgraphRelationPriority,
  type SubgraphRequest,
  type SubgraphStrategy
} from '@storyforge/contracts';
import {
  relationClassOf,
  relationPriorityRank,
  type RelationTypeClass
} from './relation-classification';
import { endpointHardEdges, findShortestPairPath } from './pair-path';
import type { SeedSelection } from './seed-selector';
import { resolveFocusIds } from './seed-selector';
import type { SubgraphRelationSource, SubgraphSourceData } from './source-loader.service';

// M3c-7 T04 扩展与打分（技术方案 §4.1/§4.2/§5、任务规划 T04、门禁 G2）
// 输入：T02 只读快照 + T03 种子选择；输出：节点/边草稿（不做预算截断与渲染，T06 负责）
// 规则：
// - 策略 E：种子诱导子图 + 种子 P0/P1 硬关系 1 跳；P2/P3 不因 1 跳自动入图（D02/D03）
// - 策略 C（D-9）：两焦点 BFS 最短路径 + 两端各 ≤2 条 P0/P1 附加；无路径仅两点无边
// - 策略 D（D-9）：阵营切片，种子即阵营成员，只保留成员集内部的边（无 1 跳/2 跳）
// - 2 跳：仅请求显式 two_hop=true，或 roleplay（B）在 1 跳硬边 <2 时（技术方案 §4.2）；C 由路径决定跳数
// - 打分：typePriority×1000 + weight×10 + focus 5 + 标签加成×0.5（标签由 T05 接入）
// - 同对节点同 relation_type 多边合并，保留分数最高/最长 label，其余进 merged_edges
// - 自环丢弃；悬空关系（端点不在本作品）进 missing_relations / unresolved_targets
// - 排序：分数降序 + edge.id 升序（D13 重复调用稳定）；种子不删，maxNodes 只截邻居

/** 类型优先级量级（技术方案 §5）：P0=4 … P3=1，远大于标签加成，标签抬不动 P2/P3 */
export const RELATION_TYPE_SCORE: Record<SubgraphRelationPriority, number> = {
  P0: 4,
  P1: 3,
  P2: 2,
  P3: 1
};

/** 类型量级倍数：4×1000 远大于标签单项 50（技术方案 §5） */
export const SCORE_TYPE_SCALE = 1000;

/** 关系权重缺省值：character_relations 无 weight 列，统一按 1 计（§5 e.weight || 1） */
export const DEFAULT_RELATION_WEIGHT = 1;

/** 边与焦点角色直接相连的加成（§5） */
export const FOCUS_EDGE_BONUS = 5;

export interface SubgraphDraft {
  strategy: SubgraphStrategy;
  /** 种子（顺序即输入顺序；为空即 no_seed） */
  seed_ids: string[];
  /** 入图角色：种子在前，邻居按最好边分数降序追加 */
  node_ids: string[];
  /** 已打分并稳定排序的边 */
  edges: SubgraphEdge[];
  /** 同对节点合并时被丢弃的边 id（§4.1） */
  merged_edge_ids: string[];
  /** 悬空关系 id（端点已归档/合并或数据缺失） */
  missing_relation_ids: string[];
  /** 悬空关系的未知端点 id，不猜名字 */
  unresolved_targets: string[];
  /** 是否实际用上了 2 跳 */
  two_hop_applied: boolean;
}

interface CollectedRelation {
  relation: SubgraphRelationSource;
  priority: SubgraphRelationPriority;
  relation_type: RelationTypeClass;
  score: number;
}

interface NeighborCandidate {
  id: string;
  score: number;
  edge_id: string;
}

interface FrontierResult {
  /** 可追加的邻居，已按「分数降序 → 边 id → 角色 id」稳定排序 */
  neighbors: NeighborCandidate[];
  /** 本轮出现的硬关系（含对端已在图内的），供最终按节点集过滤 */
  relations: CollectedRelation[];
  /** 本轮硬关系条数：判断 B 策略是否允许 2 跳 */
  edge_count: number;
}

/**
 * 边打分（技术方案 §5）。
 * @param relation 只需两端 id：T04 传关系行，T05 重算时传已构建的边
 * @param tagBoostSum tagBoost(source) + tagBoost(target)，T04 传 0，T05 传入标签加成
 */
export function scoreRelation(params: {
  relation: Pick<SubgraphRelationSource, 'source_id' | 'target_id'>;
  priority: SubgraphRelationPriority;
  focusCharacterIds: ReadonlySet<string>;
  tagBoostSum?: number;
}): number {
  const tagBoostSum = params.tagBoostSum ?? 0;
  const focusIncident =
    params.focusCharacterIds.has(params.relation.source_id) ||
    params.focusCharacterIds.has(params.relation.target_id);
  return Math.round(
    RELATION_TYPE_SCORE[params.priority] * SCORE_TYPE_SCALE +
      DEFAULT_RELATION_WEIGHT * 10 +
      (focusIncident ? FOCUS_EDGE_BONUS : 0) +
      tagBoostSum * 0.5
  );
}

/**
 * 种子诱导 + 硬关系扩展，产出已打分并稳定排序的节点/边草稿。
 * 跨作品 / 已归档 / 已合并角色在 T02 快照里已被排除，此处再按快照校验一次（D11）。
 */
export function expandSubgraph(
  source: SubgraphSourceData,
  request: SubgraphRequest,
  selection: SeedSelection
): SubgraphDraft {
  const strategy = selection.strategy;
  const seedIds = uniqueIds(selection.seed_ids.filter((id) => source.characterById.has(id)));
  const focus = new Set(
    resolveFocusIds(request).filter((id) => source.characterById.has(id))
  );

  if (seedIds.length === 0) {
    return {
      strategy,
      seed_ids: [],
      node_ids: [],
      edges: [],
      merged_edge_ids: [],
      missing_relation_ids: [],
      unresolved_targets: [],
      two_hop_applied: false
    };
  }

  const seedSet = new Set(seedIds);
  const collected = new Map<string, CollectedRelation>();
  const nodeIds = [...seedIds];
  const included = new Set(seedIds);

  // 策略 C：成对路径，不走 E 的泛化 1 跳（D-9）；不足两名种子按 E 处理（duet 选择器保证 0 或 2）
  if (strategy === 'C' && seedIds.length >= 2) {
    return expandPairPath(source, seedIds, focus);
  }

  // 1) 种子诱导子图：两端都在种子的边全部入图，不受优先级限制（§4.1）
  for (const relation of source.relations) {
    if (relation.source_id === relation.target_id) continue;
    if (!seedSet.has(relation.source_id) || !seedSet.has(relation.target_id)) continue;
    collect(collected, source, relation, focus);
  }

  // 策略 D（阵营切片）：只做成员诱导子图——成员即全部入图节点，边只取两端都在成员集内的；
  // 不做 1 跳/2 跳，不引入跨阵营成员，也不从标签/描述推导阵营（D-9）
  if (strategy === 'D') {
    return finalizeDraft(source, 'D', seedIds, nodeIds, collected, false);
  }

  // 2) 1 跳：仅 P0/P1 硬关系把邻居拉进图
  const hop1 = hardFrontier(source, seedSet, included, focus);
  for (const entry of hop1.relations) collected.set(entry.relation.id, entry);
  appendNeighbors(hop1.neighbors, nodeIds, included);

  // 3) 2 跳：显式 two_hop，或 roleplay（B）在 1 跳硬边 <2 时允许（§4.2）
  const allowSecondHop = request.two_hop === true || (strategy === 'B' && hop1.edge_count < 2);
  let twoHopApplied = false;
  if (allowSecondHop && nodeIds.length < SUBGRAPH_MAX_NODES) {
    const level1 = new Set(hop1.neighbors.map((neighbor) => neighbor.id).filter((id) => included.has(id)));
    if (level1.size > 0) {
      const hop2 = hardFrontier(source, level1, included, focus);
      for (const entry of hop2.relations) {
        if (!collected.has(entry.relation.id)) collected.set(entry.relation.id, entry);
      }
      twoHopApplied = appendNeighbors(hop2.neighbors, nodeIds, included) > 0;
    }
  }

  // 4) 收敛到最终节点集：两端都在图内才算边；自环已排除
  return finalizeDraft(source, strategy, seedIds, nodeIds, collected, twoHopApplied);
}

/**
 * 策略 C（成对路径，技术方案 §4.2）：
 * a、b 两点最短路径 + 两端各 ≤2 条 P0/P1 附加；无路径时仅两点无边。
 * 跳数由路径决定，不受 two_hop 影响（two_hop 只作用于 E/B）。
 */
function expandPairPath(
  source: SubgraphSourceData,
  seedIds: readonly string[],
  focus: ReadonlySet<string>
): SubgraphDraft {
  const pair = findShortestPairPath(source, seedIds[0]!, seedIds[1]!);
  const collected = new Map<string, CollectedRelation>();
  const nodeIds: string[] = [];
  const included = new Set<string>();

  // 种子（a、b）固定在最前，截断时不会被删
  for (const seedId of seedIds) {
    if (included.has(seedId)) continue;
    included.add(seedId);
    nodeIds.push(seedId);
  }
  // 路径中间人按路径顺序追加，受 maxNodes 约束
  for (const nodeId of pair.node_ids) {
    if (included.has(nodeId) || nodeIds.length >= SUBGRAPH_MAX_NODES) continue;
    included.add(nodeId);
    nodeIds.push(nodeId);
  }
  for (const relation of pair.edges) collect(collected, source, relation, focus);

  // 两端各最多 2 条 P0/P1 硬边：只补图外邻居，避免与路径边重复
  for (const endpointId of seedIds.slice(0, 2)) {
    for (const incident of endpointHardEdges(source, endpointId, included)) {
      collect(collected, source, incident.relation, focus);
      if (included.has(incident.other_id) || nodeIds.length >= SUBGRAPH_MAX_NODES) continue;
      included.add(incident.other_id);
      nodeIds.push(incident.other_id);
    }
  }

  return finalizeDraft(
    source,
    'C',
    seedIds,
    nodeIds,
    collected,
    pair.connected && pair.edges.length >= 2
  );
}

/** 收敛节点集、合并并行边、排序并收集悬空关系（C/E/B 共用） */
function finalizeDraft(
  source: SubgraphSourceData,
  strategy: SubgraphStrategy,
  seedIds: readonly string[],
  nodeIds: string[],
  collected: Map<string, CollectedRelation>,
  twoHopApplied: boolean
): SubgraphDraft {
  const nodeSet = new Set(nodeIds);
  const candidates = [...collected.values()].filter(
    (candidate) =>
      nodeSet.has(candidate.relation.source_id) && nodeSet.has(candidate.relation.target_id)
  );
  const merged = mergeParallel(candidates);
  merged.edges.sort((left, right) => right.score - left.score || left.id.localeCompare(right.id));

  const dangling = collectDangling(source, nodeSet);

  return {
    strategy,
    seed_ids: [...seedIds],
    node_ids: nodeIds,
    edges: merged.edges,
    merged_edge_ids: merged.merged_edge_ids,
    missing_relation_ids: dangling.missing_relation_ids,
    unresolved_targets: dangling.unresolved_targets,
    two_hop_applied: twoHopApplied
  };
}

/** 收集一条边候选（跳过自环与跨快照端点） */
function collect(
  collected: Map<string, CollectedRelation>,
  source: SubgraphSourceData,
  relation: SubgraphRelationSource,
  focus: ReadonlySet<string>
): void {
  if (collected.has(relation.id)) return;
  if (relation.source_id === relation.target_id) return;
  if (!source.characterById.has(relation.source_id) || !source.characterById.has(relation.target_id)) {
    return;
  }
  const { priority, relation_type } = relationClassOf(relation.type_code, relation.group_key);
  collected.set(relation.id, {
    relation,
    priority,
    relation_type,
    score: scoreRelation({ relation, priority, focusCharacterIds: focus })
  });
}

/** 从 frontier 出发找 P0/P1 硬关系邻居；已入图的对端只补边不加点 */
function hardFrontier(
  source: SubgraphSourceData,
  frontier: ReadonlySet<string>,
  included: ReadonlySet<string>,
  focus: ReadonlySet<string>
): FrontierResult {
  const relations = new Map<string, CollectedRelation>();
  const best = new Map<string, NeighborCandidate>();

  for (const characterId of frontier) {
    for (const relation of source.relationsByCharacter.get(characterId) ?? []) {
      if (relation.source_id === relation.target_id) continue;
      const { priority, relation_type } = relationClassOf(relation.type_code, relation.group_key);
      if (relationPriorityRank(priority) > 1) continue;
      const otherId = relation.source_id === characterId ? relation.target_id : relation.source_id;
      if (!source.characterById.has(otherId)) continue;

      const score = scoreRelation({ relation, priority, focusCharacterIds: focus });
      if (!relations.has(relation.id)) {
        relations.set(relation.id, { relation, priority, relation_type, score });
      }
      if (included.has(otherId)) continue;

      const current = best.get(otherId);
      if (!current || score > current.score || (score === current.score && relation.id < current.edge_id)) {
        best.set(otherId, { id: otherId, score, edge_id: relation.id });
      }
    }
  }

  const neighbors = [...best.values()].sort(
    (left, right) =>
      right.score - left.score ||
      left.edge_id.localeCompare(right.edge_id) ||
      left.id.localeCompare(right.id)
  );
  const relationList = [...relations.values()];
  return { neighbors, relations: relationList, edge_count: relationList.length };
}

/** 按顺序追加邻居直到 maxNodes；返回实际新增数量 */
function appendNeighbors(
  neighbors: readonly NeighborCandidate[],
  nodeIds: string[],
  included: Set<string>
): number {
  let added = 0;
  for (const neighbor of neighbors) {
    if (nodeIds.length >= SUBGRAPH_MAX_NODES) break;
    if (included.has(neighbor.id)) continue;
    included.add(neighbor.id);
    nodeIds.push(neighbor.id);
    added += 1;
  }
  return added;
}

/**
 * 同对节点 + 同归一类型的多边合并：保留分数最高、其次 label 最长、再次 id 最小的一条，
 * 其余记入 merged_edge_ids（§4.1）。不同归一类型（如既是家人又是宿敌）各自保留。
 */
function mergeParallel(candidates: readonly CollectedRelation[]): {
  edges: SubgraphEdge[];
  merged_edge_ids: string[];
} {
  const groups = new Map<string, CollectedRelation[]>();
  for (const candidate of candidates) {
    const pair = [candidate.relation.source_id, candidate.relation.target_id].sort().join('|');
    const key = `${pair}|${candidate.relation_type}`;
    const group = groups.get(key) ?? [];
    group.push(candidate);
    groups.set(key, group);
  }

  const edges: SubgraphEdge[] = [];
  const mergedIds: string[] = [];
  for (const group of groups.values()) {
    group.sort(
      (left, right) =>
        right.score - left.score ||
        right.relation.label.length - left.relation.label.length ||
        left.relation.id.localeCompare(right.relation.id)
    );
    const [keeper, ...rest] = group;
    if (!keeper) continue;
    edges.push(toEdge(keeper));
    for (const loser of rest) mergedIds.push(loser.relation.id);
  }

  mergedIds.sort((left, right) => left.localeCompare(right));
  return {
    edges,
    merged_edge_ids: mergedIds.slice(0, SUBGRAPH_MAX_EDGES)
  };
}

function toEdge(candidate: CollectedRelation): SubgraphEdge {
  return {
    id: candidate.relation.id,
    source_id: candidate.relation.source_id,
    target_id: candidate.relation.target_id,
    relation_type: candidate.relation_type,
    label: candidate.relation.label,
    reverse_label: candidate.relation.reverse_label,
    priority: candidate.priority,
    directed: candidate.relation.directed,
    score: candidate.score
  };
}

/**
 * 悬空关系：端点不在本作品可用角色集内（已归档/已合并/数据缺失）。
 * 只在已知端点入图时上报；未知端点 id 原样返回，不猜名字（D12）。
 */
function collectDangling(
  source: SubgraphSourceData,
  nodeSet: ReadonlySet<string>
): { missing_relation_ids: string[]; unresolved_targets: string[] } {
  const missing: string[] = [];
  const unresolved: string[] = [];
  for (const relation of source.danglingRelations) {
    if (missing.length >= SUBGRAPH_MAX_EDGES) break;
    const hasSource = source.characterById.has(relation.source_id);
    const hasTarget = source.characterById.has(relation.target_id);
    if (!hasSource && !hasTarget) continue;
    const knownId = hasSource ? relation.source_id : relation.target_id;
    if (!nodeSet.has(knownId)) continue;
    missing.push(relation.id);
    if (unresolved.length < SUBGRAPH_MAX_EDGES) {
      unresolved.push(hasSource ? relation.target_id : relation.source_id);
    }
  }
  return { missing_relation_ids: missing, unresolved_targets: unresolved };
}

function uniqueIds(ids: readonly string[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const id of ids) {
    if (seen.has(id)) continue;
    seen.add(id);
    result.push(id);
  }
  return result;
}
