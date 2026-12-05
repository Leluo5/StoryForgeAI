/**
 * M3c-5 知识库增强 · T06 标签建议（LLM 层）类型定义 · 移植自提示词真源
 * 真源：docs/02-技术与架构/knowledge-prompts/tagSuggestion.ts（02-技术方案 §5.3 常量移植）
 *
 * 约束：本文件只移植「分类常量与结果类型」，保持真源导出签名；
 *       系统/用户提示词文本一律由 tag-suggestion.provider.ts 从
 *       docs/02-技术与架构/knowledge-prompts/tagSuggestion.ts 导入，不得复制。
 */

export const TAG_CATEGORIES = [
  'theme',
  'element',
  'craft',
  'mood',
  'usage',
  'entity',
  'custom'
] as const;

export type TagCategory = (typeof TAG_CATEGORIES)[number];

export type TagSuggestionItem = {
  name: string;
  slug_hint: string;
  category: TagCategory;
  confidence: number;
  reason: string;
};

export type NewTagCandidate = {
  name: string;
  category: TagCategory;
  confidence: number;
  reason: string;
};

export type TagSuggestionResult = {
  suggestions: TagSuggestionItem[];
  new_tag_candidates: NewTagCandidate[];
};