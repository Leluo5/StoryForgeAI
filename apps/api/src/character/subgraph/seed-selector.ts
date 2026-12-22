import {
  SUBGRAPH_MAX_NODES,
  type SubgraphRequest,
  type SubgraphStrategy,
  type SubgraphTaskType
} from '@storyforge/contracts';
import type { SubgraphSourceData } from './source-loader.service';
import { relationClassOf, relationPriorityRank } from './relation-classification';

// M3c-7 T03 种子选择（技术方案 §3、任务规划 T03、门禁 G2）
// 四种任务类型的种子规则与上限：
//   scene_write：焦点角色 + 场景节点归属 + 章节出场，上限 6
//   roleplay：扮演角色（首个焦点）+ 其 P0/P1 硬关系 1 跳，上限 4
//   plot_derive：起点节点归属 + 其 P0/P1 硬关系 1 跳，上限 6（无节点归属时回落焦点）
//   duet：两名指定角色，上限 2；不足两名即无种子
// 策略 D（阵营切片，D-9）：请求带 faction_names 即优先于上述映射，
//   种子 = 同作品内 faction 精确命中任一名称的可用角色，稳定排序，上限 8。
// 无种子不报错：返回空 seed_ids，由调用方标 no_seed 并继续生成（D07）。
// 所有 id 先经来源快照校验，跨作品 / 已归档 / 已合并角色不会成为种子（D11）。

/** 种子上限（技术方案 §3） */
export const SEED_LIMITS: Record<SubgraphTaskType, number> = {
  scene_write: 6,
  roleplay: 4,
  plot_derive: 6,
  duet: 2
};

/** 任务类型 → 抽取策略（技术方案 §4.2）：duet 两焦点走成对最短路径（C） */
export const STRATEGY_BY_TASK_TYPE: Record<SubgraphTaskType, SubgraphStrategy> = {
  scene_write: 'E',
  plot_derive: 'E',
  roleplay: 'B',
  duet: 'C'
};

/** 阵营切片（策略 D）种子上限：与 maxNodes 一致，最多 8 名成员（D-9） */
export const FACTION_SEED_LIMIT = SUBGRAPH_MAX_NODES;

/**
 * 实际执行策略（D-9）：`faction_names` 非空即走 D，显式优先于任务类型映射；
 * 为空时完全沿用 A/B/C/E。服务层的空结果/降级路径也用它，保证 meta.strategy 如实。
 */
export function resolveStrategy(
  request: Pick<SubgraphRequest, 'task_type' | 'faction_names'>
): SubgraphStrategy {
  return request.faction_names.length > 0 ? 'D' : STRATEGY_BY_TASK_TYPE[request.task_type];
}

export interface SeedSelection {
  strategy: SubgraphStrategy;
  /** 稳定有序的种子 id；为空即 no_seed */
  seed_ids: string[];
}

/** 选种子；顺序稳定（同输入同结果，D13） */
export function selectSeeds(source: SubgraphSourceData, request: SubgraphRequest): SeedSelection {
  const strategy = resolveStrategy(request);
  // 策略 D：阵营切片结构化种子，不再按任务类型取场景/焦点/出场
  if (strategy === 'D') {
    return { strategy, seed_ids: factionSeeds(source, request.faction_names) };
  }
  const limit = SEED_LIMITS[request.task_type];
  const focusIds = knownCharacters(source, request.focus_character_ids);
  const sceneNodeIds = request.scene_node_ids.filter((nodeId) => source.nodeById.has(nodeId));

  switch (request.task_type) {
    case 'duet': {
      const seeds = uniqueIds(focusIds).slice(0, 2);
      return { strategy, seed_ids: seeds.length === 2 ? seeds : [] };
    }
    case 'roleplay': {
      const centerId = focusIds[0];
      if (!centerId) return { strategy, seed_ids: [] };
      const seeds = uniqueIds([centerId, ...hardNeighbors(source, centerId)]).slice(0, limit);
      return { strategy, seed_ids: seeds };
    }
    case 'plot_derive': {
      const owners = uniqueIds(ownersOfNodes(source, sceneNodeIds));
      const base = owners.length > 0 ? owners : uniqueIds(focusIds);
      return { strategy, seed_ids: expandWithHardNeighbors(source, base, limit) };
    }
    default: {
      // scene_write：焦点优先，其次场景节点归属，最后章节出场（出场已按置信度倒序）
      const owners = ownersOfNodes(source, sceneNodeIds);
      const appearances = source.chapterAppearances.map((appearance) => appearance.character_id);
      const seeds = uniqueIds([...focusIds, ...owners, ...appearances]).slice(0, limit);
      return { strategy, seed_ids: seeds };
    }
  }
}

/**
 * 策略 D 种子（D-9）：同作品快照内 faction 精确命中任一名称的可用角色。
 * 快照已按 name_key、id 稳定排序，此处顺序沿用即可（同输入同结果，D13）。
 * 只认 characters.faction 列：不从 tags / 描述推导阵营，也不跨作品（D11）。
 */
function factionSeeds(source: SubgraphSourceData, factionNames: readonly string[]): string[] {
  const wanted = new Set(factionNames);
  const seeds: string[] = [];
  for (const character of source.characters) {
    if (seeds.length >= FACTION_SEED_LIMIT) break;
    if (!character.faction || !wanted.has(character.faction)) continue;
    seeds.push(character.id);
  }
  return seeds;
}

function knownCharacters(source: SubgraphSourceData, ids: readonly string[]): string[] {
  return ids.filter((id) => source.characterById.has(id));
}

function ownersOfNodes(source: SubgraphSourceData, nodeIds: readonly string[]): string[] {
  const owners: string[] = [];
  for (const nodeId of nodeIds) {
    for (const characterId of source.characterIdsByNode.get(nodeId) ?? []) owners.push(characterId);
  }
  return owners;
}

/** 以 base 集合为起点按顺序补硬关系邻居，直到达到上限 */
function expandWithHardNeighbors(
  source: SubgraphSourceData,
  base: string[],
  limit: number
): string[] {
  const seeds = uniqueIds(base).slice(0, limit);
  for (const characterId of [...seeds]) {
    if (seeds.length >= limit) break;
    for (const neighborId of hardNeighbors(source, characterId)) {
      if (seeds.length >= limit) break;
      if (!seeds.includes(neighborId)) seeds.push(neighborId);
    }
  }
  return seeds;
}

/** 角色的 P0/P1 硬关系邻居，按「优先级 → 关系 id → 角色 id」稳定排序 */
function hardNeighbors(source: SubgraphSourceData, characterId: string): string[] {
  const neighbors: Array<{ id: string; priority_rank: number; relation_id: string }> = [];
  for (const relation of source.relationsByCharacter.get(characterId) ?? []) {
    const { priority } = relationClassOf(relation.type_code, relation.group_key);
    const rank = relationPriorityRank(priority);
    if (rank > 1) continue;
    const otherId = relation.source_id === characterId ? relation.target_id : relation.source_id;
    if (otherId === characterId) continue;
    if (!source.characterById.has(otherId)) continue;
    neighbors.push({ id: otherId, priority_rank: rank, relation_id: relation.id });
  }
  neighbors.sort(
    (left, right) =>
      left.priority_rank - right.priority_rank ||
      left.relation_id.localeCompare(right.relation_id) ||
      left.id.localeCompare(right.id)
  );
  return neighbors.map((neighbor) => neighbor.id);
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
