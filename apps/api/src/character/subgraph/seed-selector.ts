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
// extras（卷 F 第五部）：extra_focus_ids 作为后置附加种子，原种子顺序/上限不变；
//   maxNodes 截断时原种子优先，extras 后置；D 不采纳（不引入跨阵营成员），C 仅用于补齐两名端点。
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
  /** 实际采纳的 extras 焦点（卷 F 第五部）：原种子在前，extras 后置；未采纳为空 */
  extra_focus_ids: string[];
}

/**
 * 焦点集合（卷 F 第五部合并规则）：focus ∪ extra_focus，原焦点在前。
 * 供打分、标签豁免与渲染焦点标记复用，保证 extras 与显式焦点同权但不改原优先级。
 */
export function resolveFocusIds(
  request: Pick<SubgraphRequest, 'focus_character_ids' | 'extra_focus_ids'>
): string[] {
  return uniqueIds([...request.focus_character_ids, ...request.extra_focus_ids]);
}

/** 选种子；顺序稳定（同输入同结果，D13） */
export function selectSeeds(source: SubgraphSourceData, request: SubgraphRequest): SeedSelection {
  const strategy = resolveStrategy(request);
  // 策略 D：阵营切片结构化种子，不再按任务类型取场景/焦点/出场，也不接受 extras 跨阵营成员
  const base = strategy === 'D'
    ? factionSeeds(source, request.faction_names)
    : taskTypeSeeds(source, request);
  const extras = knownCharacters(source, request.extra_focus_ids).filter((id) => !base.includes(id));
  const merged = mergeExtraSeeds(strategy, base, extras);
  return { strategy, seed_ids: merged.seed_ids, extra_focus_ids: merged.adopted };
}

/**
 * 推荐「加入生成」extras 合流（卷 F 第五部：extraFocusIds 并入 focus/scene 种子）。
 * - 原种子顺序与上限完全不变，extras 只追加在后（maxNodes 截断时优先保原种子）
 * - D 冻结：只认阵营成员，extras 不引入跨阵营成员 → 不采纳
 * - C 固定两名端点：原种子不足两名时由 extras 补齐，已满两名时 extras 不作为端点
 */
function mergeExtraSeeds(
  strategy: SubgraphStrategy,
  base: string[],
  extras: string[]
): { seed_ids: string[]; adopted: string[] } {
  if (strategy === 'D') return { seed_ids: base, adopted: [] };
  if (strategy === 'C') {
    const pair = uniqueIds([...base, ...extras]).slice(0, 2);
    if (pair.length < 2) return { seed_ids: [], adopted: [] };
    return { seed_ids: pair, adopted: pair.filter((id) => !base.includes(id)) };
  }
  const adopted = extras.slice(0, Math.max(0, SUBGRAPH_MAX_NODES - base.length));
  return { seed_ids: [...base, ...adopted], adopted };
}

/** 任务类型种子（A/B/C/E 原规则，extras 不参与优先级） */
function taskTypeSeeds(source: SubgraphSourceData, request: SubgraphRequest): string[] {
  const limit = SEED_LIMITS[request.task_type];
  const focusIds = knownCharacters(source, request.focus_character_ids);
  const sceneNodeIds = request.scene_node_ids.filter((nodeId) => source.nodeById.has(nodeId));

  switch (request.task_type) {
    case 'duet': {
      // 成对路径固定两名端点：不足两名由 extras 补齐（见 mergeExtraSeeds），补齐后仍不足才 no_seed
      return uniqueIds(focusIds).slice(0, 2);
    }
    case 'roleplay': {
      const centerId = focusIds[0];
      if (!centerId) return [];
      return uniqueIds([centerId, ...hardNeighbors(source, centerId)]).slice(0, limit);
    }
    case 'plot_derive': {
      const owners = uniqueIds(ownersOfNodes(source, sceneNodeIds));
      const base = owners.length > 0 ? owners : uniqueIds(focusIds);
      return expandWithHardNeighbors(source, base, limit);
    }
    default: {
      // scene_write：焦点优先，其次场景节点归属，最后章节出场（出场已按置信度倒序）
      const owners = ownersOfNodes(source, sceneNodeIds);
      const appearances = source.chapterAppearances.map((appearance) => appearance.character_id);
      return uniqueIds([...focusIds, ...owners, ...appearances]).slice(0, limit);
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
