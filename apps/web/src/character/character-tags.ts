// ============================================================================
// 角色版图 · 标签过滤数据（设计：子图图谱 · 卷 S2 §六「图谱 UI 过滤」）
// 标签来源与后端 tag-filter 一致：仅「已关联知识库档案（linked）」的角色，
// 取其来源条目的知识库标签。前端只读，不新增契约字段：
//   GET /works/:workId/characters（复用，拿 profile_source.source_character_id）
//   GET /knowledge/entries?types=character（复用，拿条目 tags）
// 两条请求任一失败都降级为空索引，不影响版图主体渲染。
// ============================================================================

import type { CharacterBoardResponse } from '@storyforge/contracts';
import { characterClient, type CharacterClient } from './character-client';
import { knowledgeClient, type KnowledgeClient } from '../knowledge/knowledge-client';

export interface CharacterTagIndex {
  /** 角色 id → 标签名（去重、排序） */
  byCharacter: Record<string, string[]>;
  /** 全部可用标签（去重、排序），供筛选控件候选项 */
  tags: string[];
}

export const EMPTY_CHARACTER_TAG_INDEX: CharacterTagIndex = { byCharacter: {}, tags: [] };

export type CharacterTagLoader = (
  workId: string,
  characters: CharacterBoardResponse['characters']
) => Promise<CharacterTagIndex>;

interface LoadDeps {
  client: CharacterClient;
  /** 测试注入；缺省用真实知识库客户端 */
  knowledge?: Pick<KnowledgeClient, 'listEntries'>;
  /** 单次拉取的角色/条目上限（与列表接口上限一致） */
  limit?: number;
}

function sortUnique(values: Iterable<string>): string[] {
  // 码点序（确定性，不依赖运行环境的 ICU 排序规则）
  return [...new Set(values)].sort();
}

/**
 * 构建角色 → 标签索引。
 * 无 linked 来源（profile_source 缺失或 CHARACTER_PROFILE_LINKING 关闭）时返回空索引，
 * 控件据此提示「暂无可过滤标签」，不阻断版图。
 */
export async function loadCharacterTagIndex(
  workId: string,
  boardCharacters: CharacterBoardResponse['characters'],
  deps: LoadDeps
): Promise<CharacterTagIndex> {
  const { client, knowledge = knowledgeClient, limit = 500 } = deps;
  if (typeof client.listCharacters !== 'function') return EMPTY_CHARACTER_TAG_INDEX;

  const listed = await client.listCharacters(workId, { limit });
  const sourceToCharacter = new Map<string, string>();
  for (const character of listed.items) {
    const sourceId = character.profile_source?.source_character_id;
    if (sourceId) sourceToCharacter.set(sourceId, character.id);
  }
  if (sourceToCharacter.size === 0) return EMPTY_CHARACTER_TAG_INDEX;

  // 全局档案与当前作品私有档案都可能被 linked 引用（后端 resolveLinkSource 允许两者）
  const [globalResult, workResult] = await Promise.allSettled([
    knowledge.listEntries({ scope: 'global', types: ['character'], limit }),
    knowledge.listEntries({ scope: 'work', work_id: workId, types: ['character'], limit })
  ]);

  const byCharacter: Record<string, string[]> = {};
  for (const result of [globalResult, workResult]) {
    if (result.status !== 'fulfilled') continue;
    for (const entry of result.value.items) {
      if (entry.entry_type !== 'character' || entry.tags.length === 0) continue;
      const characterId = sourceToCharacter.get(entry.id);
      if (!characterId) continue;
      byCharacter[characterId] = sortUnique([...(byCharacter[characterId] ?? []), ...entry.tags]);
    }
  }

  // 只为版图当前成员输出，避免把已移出视图的角色标签带进候选项
  const boardIds = new Set(boardCharacters.map((character) => character.id));
  const filtered: Record<string, string[]> = {};
  for (const [characterId, tags] of Object.entries(byCharacter)) {
    if (boardIds.has(characterId)) filtered[characterId] = tags;
  }

  return { byCharacter: filtered, tags: sortUnique(Object.values(filtered).flat()) };
}

/** 默认加载器：真实客户端 */
export const characterTagLoader: CharacterTagLoader = (workId, characters) =>
  loadCharacterTagIndex(workId, characters, { client: characterClient });
