/**
 * Knowledge base LLM prompts — public API
 *
 * Docs:
 * - 01-产品与设计/知识库提示词Few-shot增强版.md (v2.0)
 * - 01-产品与设计/知识库提示词判定与拆分示例.md
 * - 01-产品与设计/知识库结构化字段详细定义.md
 * - 01-产品与设计/知识库自动打标提示词.md (v1.0)
 * - 01-产品与设计/知识库标签系统设计.md
 */

export {
  KNOWLEDGE_ENTRY_TYPES,
  CHARACTER_P0_FIELDS,
  type KnowledgeEntryType,
  type TypeDetectionResult,
} from './types';

export {
  TYPE_DETECTION_SYSTEM_PROMPT,
  buildTypeDetectionUserPrompt,
} from './typeDetection';

export {
  STRUCTURED_PROMPTS,
  getStructuredSystemPrompt,
  buildStructuredUserPrompt,
} from './structuredPrompts';

export {
  TAG_CATEGORIES,
  TAG_SUGGESTION_SYSTEM_PROMPT,
  buildTagSuggestionUserPrompt,
  type TagCategory,
  type TagSuggestionItem,
  type NewTagCandidate,
  type TagSuggestionResult,
  type BuildTagSuggestionUserParams,
} from './tagSuggestion';

export {
  SYSTEM_TAG_SEEDS,
  TYPE_CATEGORY_PRIORS,
  buildSynonymMap,
  normalizeSurface,
  slugFromName,
  matchTagsByDictionary,
  type SystemTagSeed,
  type RuleHit,
} from './tagDictionary';

export {
  extractJsonObject,
  parseTagSuggestionResult,
  mergeTagSuggestions,
  pickPrefillSlugs,
  type MergeOptions,
  type MergedTagSuggestion,
} from './tagSuggestionParse';
