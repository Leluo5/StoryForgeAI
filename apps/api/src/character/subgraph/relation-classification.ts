import type { SubgraphRelationPriority } from '@storyforge/contracts';

// M3c-7 关系归一与优先级（技术方案 §4.1/§5；真源：docs/01-产品与设计/关系类型归一规则表.md）
// 作品内 23 类内置 code → 7 类 relationType → P0–P3：
//   P0 family/mentor/romance（几乎总注入）、P1 enemy（防立场写崩）、
//   P2 ally/faction（预算内）、P3 other（最后，可截断）
// 未知 code 一律 other：宁可 other，不猜 family/enemy（归一规则表 §1.2）。
// T03 只用「是否 P0/P1」判断 1 跳资格；T04 用 priority 做打分量级（×1000）。

export type RelationTypeClass =
  | 'family'
  | 'mentor'
  | 'romance'
  | 'enemy'
  | 'ally'
  | 'faction'
  | 'other';

export interface RelationClass {
  relation_type: RelationTypeClass;
  priority: SubgraphRelationPriority;
}

/** 类型 → 优先级（归一规则表 §2.1） */
const PRIORITY_BY_TYPE: Record<RelationTypeClass, SubgraphRelationPriority> = {
  family: 'P0',
  mentor: 'P0',
  romance: 'P0',
  enemy: 'P1',
  ally: 'P2',
  faction: 'P2',
  other: 'P3'
};

/** 内置 23 类 code 的精确归一（DEFAULT_CHARACTER_RELATION_TYPES） */
const TYPE_BY_CODE: Record<string, RelationTypeClass> = {
  kinship_father_child: 'family',
  kinship_mother_child: 'family',
  kinship_sibling: 'family',
  kinship_sister: 'family',
  kinship_spouse: 'family',
  kinship_grandparent: 'family',
  kinship_adoption: 'family',
  kinship_step: 'family',
  society_master_apprentice: 'mentor',
  society_master_servant: 'faction',
  society_same_school: 'faction',
  society_colleague: 'faction',
  society_superior_subordinate: 'faction',
  emotion_admiration: 'romance',
  emotion_lover: 'romance',
  emotion_first_love: 'romance',
  emotion_close_friend: 'ally',
  camp_ally: 'ally',
  camp_hostile: 'enemy',
  camp_nemesis: 'enemy',
  camp_loyalty: 'faction',
  other_acquaintance: 'other',
  other_competitor: 'other'
};

/**
 * 关系类型归一：先按内置 code 精确匹配，再按分组的保守回退（仅 kinship → family），
 * 其余一律 other（作者自定义类型可能语义未知，不强行归类）。
 */
export function relationClassOf(typeCode: string, groupKey: string): RelationClass {
  const relationType = TYPE_BY_CODE[typeCode] ?? (groupKey === 'kinship' ? 'family' : 'other');
  return { relation_type: relationType, priority: PRIORITY_BY_TYPE[relationType] };
}

/** P0/P1 为硬关系：种子诱导外唯一允许 1 跳扩展的类型（技术方案 §4.1） */
export function isHardRelation(typeCode: string, groupKey: string): boolean {
  const { priority } = relationClassOf(typeCode, groupKey);
  return priority === 'P0' || priority === 'P1';
}

/** 优先级排序权重：P0 最小（排最前） */
export function relationPriorityRank(priority: SubgraphRelationPriority): number {
  switch (priority) {
    case 'P0':
      return 0;
    case 'P1':
      return 1;
    case 'P2':
      return 2;
    default:
      return 3;
  }
}
