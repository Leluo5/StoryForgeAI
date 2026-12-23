// ============================================================================
// M-Rec 推荐上下文 · 当前场景角色（D-4=B）
// 依据：docs/03-规划与路线/知识库与智能推荐-规格闭环规划方案.md §4.4 T3.1
//
// 口径：
//   - 数据源复用选区索引（`GET /works/:workId/characters/index`）已下发结果，
//     其中 `last_appearance.chapter_id` 即「该角色最近出场章节」；
//   - 只取最近出场章节等于当前章节的角色，即当前章节已识别角色；
//   - 按索引下发顺序保留（稳定），同 id 去重；
//   - 无当前章节角色时返回空数组，不伪造。
// ============================================================================

import type { SelectionCharacterEntry } from '@storyforge/contracts';

/**
 * 取当前场景角色 id。
 * @param characters 选区索引下发的角色列表（work 维度）
 * @param chapterId 当前章节 id；缺失时返回空数组
 */
export function sceneCharacterIdsForChapter(
  characters: readonly SelectionCharacterEntry[] | null | undefined,
  chapterId: string | null | undefined
): string[] {
  if (!characters || !chapterId) return [];
  const seen = new Set<string>();
  const ids: string[] = [];
  for (const character of characters) {
    if (character.last_appearance?.chapter_id !== chapterId) continue;
    if (seen.has(character.id)) continue;
    seen.add(character.id);
    ids.push(character.id);
  }
  return ids;
}
