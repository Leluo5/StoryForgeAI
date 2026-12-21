// ============================================================================
// 角色版图 · 自研增量视图模型（卷 S4 · D-8）：ego 聚焦 + 边聚合
// 不引第三方图库：所有计算都是对当前版图数据的纯函数，渲染仍在 character-canvas。
//   1) ego：以选中角色为中心，按当前可见节点集做无向 BFS，取 ≤ k 跳邻居；
//   2) 边聚合：同一对节点（忽略方向）的多条关系合成一条可视边，展开后逐条还原。
// 标签过滤（卷 S2 §六）先于 ego 生效，结果取交集：ego 只在过滤后的节点集上扩散。
// ============================================================================

import type { CharacterBoardResponse, CharacterRelation } from '@storyforge/contracts';

/** 文档口径：ego 1 跳默认、2 跳封顶（卷 S4 第五部「布局策略」） */
export type CharacterFocusHops = 1 | 2;

export const DEFAULT_FOCUS_HOPS: CharacterFocusHops = 1;
export const MAX_FOCUS_HOPS: CharacterFocusHops = 2;

type RelationEnds = Pick<CharacterRelation, 'source_id' | 'target_id'>;

export interface CharacterEdgeGroup {
  /** 无向对稳定 key（min|max），同一对节点只有一条可视边 */
  key: string;
  /** 排序后的较小 id（仅用于稳定输出，不代表方向） */
  source_id: string;
  /** 排序后的较大 id */
  target_id: string;
  /** 该对节点的全部关系，按关系 id 升序（展开时逐条渲染） */
  relations: CharacterRelation[];
}

function addNeighbor(adjacency: Map<string, Set<string>>, from: string, to: string): void {
  const bucket = adjacency.get(from);
  if (bucket) bucket.add(to);
  else adjacency.set(from, new Set([to]));
}

/**
 * 计算 ego 邻域。中心不在当前可见集内时返回 null（调用方据此退出聚焦），
 * 避免「聚焦对象被标签过滤或删除后仍停留在空图」。
 */
export function resolveEgoIds(
  characters: CharacterBoardResponse['characters'],
  relations: readonly RelationEnds[],
  centerId: string | null,
  hops: CharacterFocusHops
): Set<string> | null {
  if (!centerId) return null;
  const visible = new Set(characters.map((character) => character.id));
  if (!visible.has(centerId)) return null;

  // 只在本轮可见节点间扩散：与标签过滤组合时以交集为准
  const adjacency = new Map<string, Set<string>>();
  for (const relation of relations) {
    if (!visible.has(relation.source_id) || !visible.has(relation.target_id)) continue;
    addNeighbor(adjacency, relation.source_id, relation.target_id);
    addNeighbor(adjacency, relation.target_id, relation.source_id);
  }

  const reached = new Set<string>([centerId]);
  let frontier: string[] = [centerId];
  for (let depth = 0; depth < hops; depth += 1) {
    const next: string[] = [];
    for (const id of frontier) {
      for (const neighbor of adjacency.get(id) ?? []) {
        if (reached.has(neighbor)) continue;
        reached.add(neighbor);
        next.push(neighbor);
      }
    }
    frontier = next;
    if (frontier.length === 0) break;
  }
  return reached;
}

/**
 * 同一对节点的多条边（含不同关系类型 / 方向）聚合为一条可视边。
 * 方向不参与分组：A→B 与 B→A 归入同一组，展开时各自保留方向。
 * 只聚合两端都可见的关系；孤立节点不产生分组。
 */
export function groupCharacterRelations(
  relations: readonly CharacterRelation[],
  visibleIds: ReadonlySet<string>
): CharacterEdgeGroup[] {
  const byKey = new Map<string, CharacterEdgeGroup>();
  const sorted = [...relations].sort((a, b) => a.id.localeCompare(b.id));
  for (const relation of sorted) {
    if (!visibleIds.has(relation.source_id) || !visibleIds.has(relation.target_id)) continue;
    if (relation.source_id === relation.target_id) continue;
    const [sourceId, targetId] = relation.source_id < relation.target_id
      ? [relation.source_id, relation.target_id]
      : [relation.target_id, relation.source_id];
    const key = `${sourceId}|${targetId}`;
    const existing = byKey.get(key);
    if (existing) {
      existing.relations.push(relation);
      continue;
    }
    byKey.set(key, { key, source_id: sourceId, target_id: targetId, relations: [relation] });
  }
  return [...byKey.values()].sort((a, b) => a.key.localeCompare(b.key));
}
