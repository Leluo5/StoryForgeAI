import { UnprocessableEntityException } from '@nestjs/common';
import type { EntityManager } from 'typeorm';
import { In } from 'typeorm';
import type { DerivationCharacterRef } from '@storyforge/contracts';
import type { CharacterStatus } from '../database/character-enums';
import { CharacterEntity } from '../database/character.entity';
import { CharacterRelationEntity } from '../database/character-relation.entity';
import { DerivationSessionEntity } from '../database/derivation-session.entity';
import { PlotNodeCharacterOwnerEntity } from '../database/plot-node-character-owner.entity';

/** 单次建议角色上限（§5.6） */
export const PLOT_ROSTER_LIMIT = 6;

export interface RosterSuggestion {
  character_id: string;
  name: string;
  one_line: string;
  status: CharacterStatus;
  relation_label: string | null;
  is_exclusive: boolean;
  source: 'roster';
}

export type CharacterRefContext = RosterSuggestion;

export function oneLineOf(character: CharacterEntity): string {
  const identity = character.identity?.trim();
  if (identity) return identity;
  const personality = character.personality?.trim() ?? '';
  return personality.length <= 40 ? personality : `${personality.slice(0, 39)}…`;
}

/** 关系称谓：owner→other 取正向标签，other→owner 且为有向关系取反向标签 */
function relationLabel(
  relation: CharacterRelationEntity,
  ownerId: string
): string {
  if (relation.source_id === ownerId) return relation.label;
  if (!relation.directed) return relation.label;
  return relation.reverse_label ?? relation.label;
}

/**
 * 建议参与角色（§5.6）：节点归属角色在前（专属优先），一跳关系角色在后，同组按名称。
 * 归档角色不自动带入；merged 角色不参与解析。
 */
export async function resolveRosterSuggestions(
  manager: EntityManager,
  workId: string,
  nodeId: string,
  limit = PLOT_ROSTER_LIMIT
): Promise<RosterSuggestion[]> {
  const ownerRows = await manager
    .getRepository(PlotNodeCharacterOwnerEntity)
    .find({ where: { work_id: workId, node_id: nodeId }, order: { created_at: 'ASC' } });
  if (ownerRows.length === 0) return [];

  const ownerIds = ownerRows.map((owner) => owner.character_id);
  // 作品归属在查询内校验；跨作品 id 自然查不到
  const ownerCharacters = await manager
    .getRepository(CharacterEntity)
    .find({ where: { id: In(ownerIds), work_id: workId, status: 'active' } });
  const ownerById = new Map(ownerCharacters.map((character) => [character.id, character]));

  const owners: RosterSuggestion[] = ownerRows
    .filter((owner) => ownerById.has(owner.character_id))
    .map((owner) => {
      const character = ownerById.get(owner.character_id)!;
      return {
        character_id: character.id,
        name: character.name,
        one_line: oneLineOf(character),
        status: character.status,
        relation_label: null,
        is_exclusive: owner.is_exclusive,
        source: 'roster' as const
      };
    })
    .sort((left, right) => {
      if (left.is_exclusive !== right.is_exclusive) return left.is_exclusive ? -1 : 1;
      return left.name.localeCompare(right.name, 'zh-Hans-CN');
    });

  const relations = await manager.getRepository(CharacterRelationEntity).find({
    where: [
      { work_id: workId, source_id: In(ownerIds) },
      { work_id: workId, target_id: In(ownerIds) }
    ]
  });

  // other 角色 → 与任一归属角色的关系称谓（先到先得，保持稳定）
  const relatedLabels = new Map<string, string>();
  for (const relation of relations) {
    let ownerId: string;
    let otherId: string;
    if (ownerIds.includes(relation.source_id)) {
      ownerId = relation.source_id;
      otherId = relation.target_id;
    } else {
      ownerId = relation.target_id;
      otherId = relation.source_id;
    }
    if (otherId === ownerId) continue;
    if (!relatedLabels.has(otherId)) relatedLabels.set(otherId, relationLabel(relation, ownerId));
  }

  const ownerIdSet = new Set(ownerIds);
  const relatedIds = Array.from(relatedLabels.keys()).filter((id) => !ownerIdSet.has(id));
  const relatedCharacters = relatedIds.length
    ? await manager
        .getRepository(CharacterEntity)
        .find({ where: { id: In(relatedIds), work_id: workId, status: 'active' } })
    : [];
  const relatedById = new Map(relatedCharacters.map((character) => [character.id, character]));
  const related: RosterSuggestion[] = relatedIds
    .filter((id) => relatedById.has(id))
    .map((id) => {
      const character = relatedById.get(id)!;
      return {
        character_id: character.id,
        name: character.name,
        one_line: oneLineOf(character),
        status: character.status,
        relation_label: relatedLabels.get(id) ?? null,
        is_exclusive: false,
        source: 'roster' as const
      };
    })
    .sort((left, right) => left.name.localeCompare(right.name, 'zh-Hans-CN'));

  return [...owners, ...related].slice(0, limit);
}

/**
 * 会话角色引用落库：校验作品归属与非 merged，合并文本来源。
 * 归档角色允许显式选择（仅在响应里标示 status），但不自动带入。
 */
export async function resolveCharacterRefs(
  manager: EntityManager,
  workId: string,
  refs: DerivationCharacterRef[],
  textCharacters: Array<{ name: string; description: string }>
): Promise<{
  character_refs: string[];
  character_sources: Array<{ character_id?: string; name?: string; source: 'text' | 'roster' }>;
}> {
  const textSources = textCharacters.map((character) => ({ name: character.name, source: 'text' as const }));
  if (refs.length === 0) return { character_refs: [], character_sources: textSources };

  const characters = await manager
    .getRepository(CharacterEntity)
    .find({ where: { id: In(refs.map((ref) => ref.character_id)) } });
  const byId = new Map(characters.map((character) => [character.id, character]));

  for (const ref of refs) {
    const character = byId.get(ref.character_id);
    if (!character || character.work_id !== workId) {
      throw new UnprocessableEntityException({ code: 'PLOT_CHARACTER_REF_INVALID' });
    }
    if (character.status === 'merged') {
      throw new UnprocessableEntityException({ code: 'PLOT_CHARACTER_MERGED' });
    }
  }

  const rosterSources = refs.map((ref) => ({
    character_id: ref.character_id,
    name: byId.get(ref.character_id)!.name,
    source: 'roster' as const
  }));
  return {
    character_refs: refs.map((ref) => ref.character_id),
    character_sources: [...rosterSources, ...textSources]
  };
}

/**
 * 模型上下文里的角色引用：只带名称、一句话、状态、关系称谓与专属标记，
 * 不带经历、记忆全文与完整档案（§5.6）。
 */
export async function buildCharacterRefContext(
  manager: EntityManager,
  session: DerivationSessionEntity
): Promise<CharacterRefContext[]> {
  const ids = session.character_refs ?? [];
  if (ids.length === 0) return [];

  const characters = await manager
    .getRepository(CharacterEntity)
    .find({ where: { id: In(ids), work_id: session.work_id } });
  const byId = new Map(characters.map((character) => [character.id, character]));

  const owners = await manager
    .getRepository(PlotNodeCharacterOwnerEntity)
    .find({ where: { work_id: session.work_id, node_id: session.start_node_id } });
  const ownerIds = owners.map((owner) => owner.character_id);
  const relations = ownerIds.length
    ? await manager.getRepository(CharacterRelationEntity).find({
        where: [
          { work_id: session.work_id, source_id: In(ownerIds) },
          { work_id: session.work_id, target_id: In(ownerIds) }
        ]
      })
    : [];

  const labels = new Map<string, string>();
  for (const relation of relations) {
    let ownerId: string;
    let otherId: string;
    if (ownerIds.includes(relation.source_id)) {
      ownerId = relation.source_id;
      otherId = relation.target_id;
    } else {
      ownerId = relation.target_id;
      otherId = relation.source_id;
    }
    if (otherId !== ownerId && !labels.has(otherId)) labels.set(otherId, relationLabel(relation, ownerId));
  }

  // 保持会话引用顺序，已删除角色静默忽略
  return ids
    .map((id) => byId.get(id))
    .filter((character): character is CharacterEntity => Boolean(character))
    .map((character) => ({
      character_id: character.id,
      name: character.name,
      one_line: oneLineOf(character),
      status: character.status,
      relation_label: labels.get(character.id) ?? null,
      is_exclusive: owners.some((owner) => owner.character_id === character.id && owner.is_exclusive),
      source: 'roster' as const
    }));
}
