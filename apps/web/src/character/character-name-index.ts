import type { Character } from '@storyforge/contracts';

// 角色名/别名索引：5c 一致性规则与 6c 悬停卡共用，避免两套匹配口径。
export interface CharacterTermIndex {
  /** 小写 → 角色（同名别名以首个角色为准，歧义由 5c 单独报告） */
  byTerm: Map<string, Character>;
  /** 按长度倒序的原始词条，用于最长匹配 */
  terms: { term: string; character: Character }[];
}

export function buildCharacterTermIndex(characters: readonly Character[]): CharacterTermIndex {
  const byTerm = new Map<string, Character>();
  const terms: { term: string; character: Character }[] = [];
  for (const character of characters) {
    const names = [character.name, ...character.aliases];
    for (const name of names) {
      if (!name) continue;
      const key = name.toLocaleLowerCase();
      if (!byTerm.has(key)) byTerm.set(key, character);
      terms.push({ term: name, character });
    }
  }
  terms.sort((left, right) => right.term.length - left.term.length);
  return { byTerm, terms };
}

/** 向后兼容：只返回 小写名称 → 角色 */
export function buildCharacterNameIndex(characters: readonly Character[]): Map<string, Character> {
  return buildCharacterTermIndex(characters).byTerm;
}
