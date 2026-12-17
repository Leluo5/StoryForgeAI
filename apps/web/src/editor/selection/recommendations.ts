import type { SelectionRecommendation } from '@storyforge/contracts';
import type { CommandId, EditorCommandContext } from '../types';
import { classifySelection, type SemanticInput } from './semantic';

// W22 推荐动作映射（设计 §二 2.1 表 + 评审结论「按类型插入对应组」）
// 规则：
//   - 只插推荐项，不重排主组；每组最多 1–2 条；
//   - 实体命中（人名/设定词）优先于语义类型；未过阈值不插；
//   - 跨段动作走本地非 AI 局部替换（耗时短），对话/描写走单段 AI（耗时中）。

/** 推荐动作（按类型，顺序即菜单顺序） */
const RECOMMENDED_BY_TYPE: Record<SelectionRecommendation['type'], readonly CommandId[]> = {
  // 对话：改语气、加潜台词（AI 组，单段）
  dialogue: ['ai.tone', 'ai.subtext'],
  // 描写段：补五感、提速（AI 组，单段）
  description: ['ai.sensory', 'ai.pace'],
  // 人名：打开角色卡、查关系（知识与角色组，只读）
  name: [],
  // 设定词：查看设定、加入本轮生成（知识与角色组，只读/本地）
  setting: [],
  // 跨段：拆分段落、合并段落（编辑组，本地非 AI 局部替换）
  crossBlock: ['edit.splitParagraph', 'edit.mergeParagraphs']
};

/** 实体命中的推荐动作：同名/多候选的切换由命令的 childItems 承担 */
const RECOMMENDED_CHARACTER: readonly CommandId[] = ['character.card', 'character.relations'];
const RECOMMENDED_KNOWLEDGE: readonly CommandId[] = ['knowledge.lookup', 'knowledge.inject'];

/**
 * 由分类结果得出推荐命令 id（纯函数，菜单树与单测共用同一口径）。
 * 未开启推荐（recommendation 为 undefined）、大选区跳过或未过阈值时返回空数组。
 */
export function recommendedCommandIds(recommendation?: SelectionRecommendation | undefined): readonly CommandId[] {
  if (!recommendation || recommendation.skipped || !recommendation.passed_threshold) return [];
  if (recommendation.character_ids.length > 0) return RECOMMENDED_CHARACTER;
  if (recommendation.knowledge_entry_ids.length > 0) return RECOMMENDED_KNOWLEDGE;
  return RECOMMENDED_BY_TYPE[recommendation.type];
}

/** 命令是否为本次菜单的推荐项（命令 when/labelFor 使用） */
export function isRecommendedCommand(ctx: EditorCommandContext, id: CommandId): boolean {
  return recommendedCommandIds(ctx.recommendation).includes(id);
}

/**
 * 菜单打开时计算推荐信号（语义开关 / 实体开关独立灰度，设计 §七 回滚）：
 * - 两个开关都关：返回 undefined（菜单与未实现前一致）；
 * - 只开语义：清掉实体命中（人名/设定词只做类型判定，不插实体动作）；
 * - 只开实体：只保留实体命中，语义类型的推荐动作不插。
 */
export function recommendationForMenu(
  input: SemanticInput,
  flags: { semantic: boolean; entity: boolean }
): SelectionRecommendation | undefined {
  if (!flags.semantic && !flags.entity) return undefined;
  const result = classifySelection(input);
  if (!flags.entity) {
    result.character_ids = [];
    result.knowledge_entry_ids = [];
    result.characters = [];
    result.knowledge = [];
    if (result.type === 'name' || result.type === 'setting') {
      result.passed_threshold = false;
      result.reason = 'below_threshold';
    }
  }
  if (!flags.semantic && (result.type === 'dialogue' || result.type === 'description' || result.type === 'crossBlock')) {
    result.passed_threshold = false;
    result.reason = 'below_threshold';
  }
  return result;
}
