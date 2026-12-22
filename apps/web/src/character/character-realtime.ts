// ============================================================================
// 角色版图 · 实时更新三件套（卷 S3《角色关系图谱实时更新策略》前端落地）
//   1) GraphChangeEvent：把两次版图快照的差异收敛为领域事件（node_upsert /
//      node_remove / edge_upsert / edge_rebuild / alias_change）；
//   2) 缓存失效：以稳定签名（version）判断「是否需要更新」，签名一致时保持
//      原对象引用，重复事件天然幂等；
//   3) diff 推送通道：后端暂无 SSE，前端用既有 GET board 轮询 + 在线/可见性
//      恢复补齐作为推送兜底（见 character-workspace.tsx）。
//
// 合并策略对齐文档 §6.2「局部更新与布局稳定」：
//   - 未变化的节点/边/类型/布局保留原对象引用（memo 卡片不重渲染）；
//   - 新增节点沿用服务端 layout（有坐标则不动，无坐标由网格布局补位）；
//   - 删除节点只移除自身，其余坐标不重排；
//   - 标签过滤 / ego 聚焦 / 边聚合均在合并后的 `board` 上重算，组合关系不变。
// 纯函数、无 React 依赖，便于直接单测。
// ============================================================================

import type { CharacterRelation, CharacterRelationType } from '@storyforge/contracts';
import type { CharacterBoardData, CharacterLayoutPosition } from './character-state';

export type CharacterBoardNode = CharacterBoardData['characters'][number];

/** 文档 §二 的领域事件模型（workId 由调用方补齐） */
export type CharacterGraphChangeEvent =
  | { type: 'node_upsert'; characterId: string; workId: string }
  | { type: 'node_remove'; characterId: string; workId: string }
  | { type: 'edge_upsert'; characterId: string; workId: string }
  | { type: 'edge_rebuild'; workId: string }
  | { type: 'alias_change'; characterId: string; workId: string };

export interface CharacterBoardDiff {
  changed: boolean;
  addedCharacterIds: string[];
  removedCharacterIds: string[];
  updatedCharacters: Array<{ before: CharacterBoardNode; after: CharacterBoardNode }>;
  /** 名称变化的节点：文档里对应 alias_change（可能影响关系 target 对齐） */
  renamedCharacterIds: string[];
  addedRelations: CharacterRelation[];
  removedRelations: CharacterRelation[];
  updatedRelations: Array<{ before: CharacterRelation; after: CharacterRelation }>;
  typesChanged: boolean;
  layoutChanged: boolean;
  viewChanged: boolean;
}

const UNIT = '\u001f';
const ROW = '\u001e';

function sixDimSignature(character: CharacterBoardNode): string {
  const six = character.six_dim;
  return [
    six.country_region ?? '',
    six.faith ?? '',
    six.faction ?? '',
    six.race ?? '',
    six.occupation ?? '',
    six.age_band ?? ''
  ].join(UNIT);
}

export function characterSignature(character: CharacterBoardNode): string {
  return [
    character.id,
    character.name,
    character.status,
    character.avatar_asset_id ?? '',
    sixDimSignature(character)
  ].join(UNIT);
}

function relationSignature(relation: CharacterRelation): string {
  return [
    relation.id,
    relation.source_id,
    relation.target_id,
    relation.type_id,
    relation.directed ? '1' : '0',
    relation.label,
    relation.reverse_label ?? '',
    relation.color,
    relation.line_style,
    relation.tag
  ].join(UNIT);
}

function relationTypeSignature(type: CharacterRelationType): string {
  return [type.id, type.code, type.label, type.group_key].join(UNIT);
}

function layoutSignature(entry: CharacterLayoutPosition): string {
  return [
    entry.character_id,
    entry.x === null ? '' : String(entry.x),
    entry.y === null ? '' : String(entry.y),
    entry.arranged ? '1' : '0',
    String(entry.sort_index)
  ].join(UNIT);
}

function viewSignature(view: CharacterBoardData['view']): string {
  const filters = Object.keys(view.filters)
    .sort()
    .map((key) => `${key}=${String(view.filters[key as keyof typeof view.filters])}`)
    .join(',');
  return [view.id, view.name, String(view.version), view.is_default ? '1' : '0', filters].join(UNIT);
}

/** 版图稳定签名：内容相同即版本相同（重复事件据此短路） */
export function characterBoardSignature(board: CharacterBoardData): string {
  return [
    viewSignature(board.view),
    board.characters.map(characterSignature).join(ROW),
    board.relations.map(relationSignature).join(ROW),
    board.relation_types.map(relationTypeSignature).join(ROW),
    board.layout.map(layoutSignature).join(ROW)
  ].join('||');
}

/** 对外暴露的短版本号（FNV-1a 32 位），用于 UI 提示与事件去重审计 */
export function characterBoardVersion(signature: string): string {
  let hash = 0x811c9dc5;
  for (let index = 0; index < signature.length; index += 1) {
    hash ^= signature.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(36);
}

function emptyDiff(): CharacterBoardDiff {
  return {
    changed: false,
    addedCharacterIds: [],
    removedCharacterIds: [],
    updatedCharacters: [],
    renamedCharacterIds: [],
    addedRelations: [],
    removedRelations: [],
    updatedRelations: [],
    typesChanged: false,
    layoutChanged: false,
    viewChanged: false
  };
}

/** 对比两次快照；prev 为 null 视为首次全量（只标记变更，不发领域事件） */
export function diffCharacterBoard(
  prev: CharacterBoardData | null,
  next: CharacterBoardData
): CharacterBoardDiff {
  const diff = emptyDiff();
  if (!prev) {
    return {
      ...diff,
      changed: true,
      addedCharacterIds: next.characters.map((character) => character.id),
      addedRelations: [...next.relations],
      typesChanged: true,
      layoutChanged: true,
      viewChanged: true
    };
  }

  const prevCharacters = new Map(prev.characters.map((character) => [character.id, character]));
  const nextCharacterIds = new Set(next.characters.map((character) => character.id));
  for (const character of next.characters) {
    const before = prevCharacters.get(character.id);
    if (!before) {
      diff.addedCharacterIds.push(character.id);
      continue;
    }
    if (characterSignature(before) !== characterSignature(character)) {
      diff.updatedCharacters.push({ before, after: character });
      if (before.name !== character.name) diff.renamedCharacterIds.push(character.id);
    }
  }
  for (const character of prev.characters) {
    if (!nextCharacterIds.has(character.id)) diff.removedCharacterIds.push(character.id);
  }

  const prevRelations = new Map(prev.relations.map((relation) => [relation.id, relation]));
  const nextRelationIds = new Set(next.relations.map((relation) => relation.id));
  for (const relation of next.relations) {
    const before = prevRelations.get(relation.id);
    if (!before) {
      diff.addedRelations.push(relation);
      continue;
    }
    if (relationSignature(before) !== relationSignature(relation)) {
      diff.updatedRelations.push({ before, after: relation });
    }
  }
  for (const relation of prev.relations) {
    if (!nextRelationIds.has(relation.id)) diff.removedRelations.push(relation);
  }

  diff.typesChanged = prev.relation_types.map(relationTypeSignature).join(ROW)
    !== next.relation_types.map(relationTypeSignature).join(ROW);
  diff.layoutChanged = prev.layout.map(layoutSignature).join(ROW)
    !== next.layout.map(layoutSignature).join(ROW);
  diff.viewChanged = viewSignature(prev.view) !== viewSignature(next.view);
  diff.changed = diff.addedCharacterIds.length > 0
    || diff.removedCharacterIds.length > 0
    || diff.updatedCharacters.length > 0
    || diff.addedRelations.length > 0
    || diff.removedRelations.length > 0
    || diff.updatedRelations.length > 0
    || diff.typesChanged
    || diff.layoutChanged
    || diff.viewChanged;
  return diff;
}

/**
 * 增量合并：按 id 保留未变化项的原对象引用（卡片 memo 与下游 memo 不失效）。
 * 顺序跟随服务端快照；新节点坐标为服务端 layout 原值（无坐标交由网格布局补位）。
 */
export function mergeCharacterBoard(
  prev: CharacterBoardData | null,
  next: CharacterBoardData,
  diff: CharacterBoardDiff
): CharacterBoardData {
  if (!prev) return next;
  if (!diff.changed) return prev;

  const prevCharacters = new Map(prev.characters.map((character) => [character.id, character]));
  const characters = next.characters.map((character) => {
    const before = prevCharacters.get(character.id);
    return before && characterSignature(before) === characterSignature(character) ? before : character;
  });

  const prevRelations = new Map(prev.relations.map((relation) => [relation.id, relation]));
  const relations = next.relations.map((relation) => {
    const before = prevRelations.get(relation.id);
    return before && relationSignature(before) === relationSignature(relation) ? before : relation;
  });

  let relationTypes = prev.relation_types;
  if (diff.typesChanged) {
    const prevTypes = new Map(prev.relation_types.map((type) => [type.id, type]));
    relationTypes = next.relation_types.map((type) => {
      const before = prevTypes.get(type.id);
      return before && relationTypeSignature(before) === relationTypeSignature(type) ? before : type;
    });
  }

  let layout = prev.layout;
  if (diff.layoutChanged) {
    const prevLayout = new Map(prev.layout.map((entry) => [entry.character_id, entry]));
    layout = next.layout.map((entry) => {
      const before = prevLayout.get(entry.character_id);
      return before && layoutSignature(before) === layoutSignature(entry) ? before : entry;
    });
  }

  return {
    view: diff.viewChanged ? next.view : prev.view,
    characters,
    relations,
    relation_types: relationTypes,
    layout
  };
}

/** 快照合并 + 差异：签名一致时返回原 board（引用不变，幂等） */
export function mergeBoardSnapshot(
  prev: CharacterBoardData | null,
  next: CharacterBoardData
): { board: CharacterBoardData; diff: CharacterBoardDiff } {
  const diff = diffCharacterBoard(prev, next);
  return { board: mergeCharacterBoard(prev, next, diff), diff };
}

/** 差异 → 领域事件（按 type + 角色去重，重复事件不会产生重复条目） */
export function toGraphChangeEvents(
  diff: CharacterBoardDiff,
  workId: string
): CharacterGraphChangeEvent[] {
  if (!diff.changed) return [];
  const events: CharacterGraphChangeEvent[] = [];
  const seen = new Set<string>();
  const push = (event: CharacterGraphChangeEvent): void => {
    const key = event.type === 'edge_rebuild' ? event.type : `${event.type}:${event.characterId}`;
    if (seen.has(key)) return;
    seen.add(key);
    events.push(event);
  };

  for (const characterId of diff.addedCharacterIds) {
    push({ type: 'node_upsert', characterId, workId });
  }
  for (const characterId of diff.removedCharacterIds) {
    push({ type: 'node_remove', characterId, workId });
  }
  const renamed = new Set(diff.renamedCharacterIds);
  for (const { after } of diff.updatedCharacters) {
    push(renamed.has(after.id)
      ? { type: 'alias_change', characterId: after.id, workId }
      : { type: 'node_upsert', characterId: after.id, workId });
  }
  for (const relation of diff.addedRelations) {
    push({ type: 'edge_upsert', characterId: relation.source_id, workId });
  }
  for (const relation of diff.updatedRelations) {
    push({ type: 'edge_upsert', characterId: relation.after.source_id, workId });
  }
  // 删除边按「源角色出边重算」处理：与文档 edge_upsert 的语义一致
  for (const relation of diff.removedRelations) {
    push({ type: 'edge_upsert', characterId: relation.source_id, workId });
  }
  if (diff.typesChanged) {
    push({ type: 'edge_rebuild', workId });
  }
  return events;
}
