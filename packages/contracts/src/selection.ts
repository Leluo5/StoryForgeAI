import { z } from 'zod';

// W22 选区菜单强化 P1/P2（设计：docs/01-产品与设计/选区菜单强化设计-P1P2.md）
// 产品口径（2026-12-17 已确认）：
//   1. 「设定词」索引：知识条目与「设定集」合并为同一索引（本契约只有一个 knowledge index，
//      entry_type='setting' 的条目与其它条目同列，不另建索引）。
//   2. 缓存：服务端为主、前端持久化兜底（响应带 version，前端按 version 覆盖本地缓存）。
//   3. 「最近出场」沿用 chapter_character_appearances（角色索引只读投影，不新建数据源）。
//   4. 耗时标签只显示短/中/长，不暴露秒数：
//      短 = 只读查询与非 AI 局部替换；
//      中 = 单段 AI 润色/改写/扩写与单章一致性检查；
//      长 = 跨章一致性检查、整章重写/续写、多段批量改写。
//   5. 一致性检查复用 W25a 现有入口（本契约不新增检查端点）。
//   6. 匹配阈值可配置，默认语义 0.6 / 人名 0.7。
//   7. 选区 > 5000 字时语义分类与「跨段」信号都跳过。

/** 语义/设定词匹配阈值默认值（可配置，服务端通过索引响应下发） */
export const SELECTION_SEMANTIC_THRESHOLD_DEFAULT = 0.6;
/** 人名匹配阈值默认值（精确名 > 别名 > 前缀，低于阈值不展示动作） */
export const SELECTION_NAME_THRESHOLD_DEFAULT = 0.7;
/** 超过该字数的选区跳过语义分类与「跨段」信号（口径 7） */
export const SELECTION_MAX_CLASSIFY_CHARS = 5000;
/** 跨段判定：选区覆盖 ≥3 个文本块（设计 §2.1） */
export const SELECTION_CROSS_BLOCK_MIN_BLOCKS = 3;

export const selectionThresholdsSchema = z.object({
  semantic: z.number().min(0).max(1),
  name: z.number().min(0).max(1)
});
export type SelectionThresholds = z.infer<typeof selectionThresholdsSchema>;

/** 默认阈值（前端在索引不可用时兜底，取值与产品口径一致） */
export const SELECTION_THRESHOLDS_DEFAULT: SelectionThresholds = {
  semantic: SELECTION_SEMANTIC_THRESHOLD_DEFAULT,
  name: SELECTION_NAME_THRESHOLD_DEFAULT
};

/** 选区语义类型（本地规则分类，不让 LLM 进同步路径） */
export const selectionSemanticTypeSchema = z.enum([
  'dialogue',
  'description',
  'name',
  'setting',
  'crossBlock'
]);
export type SelectionSemanticType = z.infer<typeof selectionSemanticTypeSchema>;

/** 耗时三档（界面只显示短/中/长，不暴露秒数） */
export const selectionCostSchema = z.enum(['short', 'medium', 'long']);
export type SelectionCost = z.infer<typeof selectionCostSchema>;

export const SELECTION_COST_LABEL: Record<SelectionCost, string> = {
  short: '短',
  medium: '中',
  long: '长'
};

/** 动作耗时归类（口径 4）：只读查询 / 非 AI 局部替换短；单段 AI 与单章检查中；跨章/整章/批量长 */
export const SELECTION_COST_ACTIONS = [
  'read_only',
  'local_replace',
  'single_paragraph_ai',
  'single_chapter_consistency',
  'cross_chapter_consistency',
  'whole_chapter_ai',
  'batch_ai'
] as const;
export type SelectionCostAction = (typeof SELECTION_COST_ACTIONS)[number];

export const SELECTION_COST_BY_ACTION: Record<SelectionCostAction, SelectionCost> = {
  read_only: 'short',
  local_replace: 'short',
  single_paragraph_ai: 'medium',
  single_chapter_consistency: 'medium',
  cross_chapter_consistency: 'long',
  whole_chapter_ai: 'long',
  batch_ai: 'long'
};

/** 角色索引「最近出场」：章节 id / 标题 / 全书章序（章序由章节位置计算，不用时间） */
export const selectionCharacterAppearanceSchema = z.object({
  chapter_id: z.string().uuid(),
  chapter_title: z.string().max(200),
  chapter_position: z.number().int()
});
export type SelectionCharacterAppearance = z.infer<typeof selectionCharacterAppearanceSchema>;

export const selectionCharacterEntrySchema = z.object({
  id: z.string().uuid(),
  name: z.string().min(1).max(60),
  /** 身份（同名时展示「名字 · 身份」供纠正） */
  identity: z.string().max(80).nullable(),
  aliases: z.array(z.string().min(1).max(60)),
  /** 最近出场：无出场记录为 null（数据源 chapter_character_appearances） */
  last_appearance: selectionCharacterAppearanceSchema.nullable()
});
export type SelectionCharacterEntry = z.infer<typeof selectionCharacterEntrySchema>;

export const selectionCharacterIndexResponseSchema = z.object({
  work_id: z.string().uuid(),
  /** 内容版本（最大 updated_at 毫秒串）：前端据此决定是否覆盖本地缓存 */
  version: z.string().max(64),
  /** 生效阈值（服务端配置，前端默认值兜底） */
  thresholds: selectionThresholdsSchema,
  characters: z.array(selectionCharacterEntrySchema)
});
export type SelectionCharacterIndexResponse = z.infer<typeof selectionCharacterIndexResponseSchema>;

export const selectionKnowledgeEntrySchema = z.object({
  id: z.string().uuid(),
  title: z.string().min(1).max(200),
  /** 条目类型：setting（设定集）与其它类型同列（口径 1） */
  entry_type: z.string().max(32),
  /** 标签名（作者域 + 作品域合并展示；匹配用 name 而非 slug） */
  tags: z.array(z.string().min(1).max(40)),
  library_scope: z.enum(['global', 'work'])
});
export type SelectionKnowledgeEntry = z.infer<typeof selectionKnowledgeEntrySchema>;

export const selectionKnowledgeIndexResponseSchema = z.object({
  work_id: z.string().uuid(),
  version: z.string().max(64),
  thresholds: selectionThresholdsSchema,
  entries: z.array(selectionKnowledgeEntrySchema)
});
export type SelectionKnowledgeIndexResponse = z.infer<typeof selectionKnowledgeIndexResponseSchema>;

/** 语义分类结果（前端本地纯函数产物；随菜单上下文一次性传入，不落库） */
export const selectionRecommendationSchema = z.object({
  type: selectionSemanticTypeSchema,
  confidence: z.number().min(0).max(1),
  /** 命中角色（按名字·身份排序，同名时供「不是这个角色」切换） */
  character_ids: z.array(z.string().uuid()).max(5),
  /** 命中知识条目 / 设定集（合并索引内，供子菜单切换） */
  knowledge_entry_ids: z.array(z.string().uuid()).max(5),
  /** 是否达到阈值（false 时只记录类型，不插入推荐动作） */
  passed_threshold: z.boolean(),
  /** 大选区跳过分类（>5000 字）：type 回落 description、confidence=0 */
  skipped: z.boolean()
});
export type SelectionRecommendation = z.infer<typeof selectionRecommendationSchema>;
