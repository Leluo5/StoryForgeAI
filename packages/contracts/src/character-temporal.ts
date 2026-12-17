import { z } from 'zod';

// RA-4 T01 关系时序与出场契约（技术方案 §3.2、§3.3、§3.4）
// 覆盖：关系生效区间字段、出场来源、cast 查询、区间修正。
// 服务端与契约类型对齐（AppearanceSource / RelationTemporalFields）。

const id = z.string().uuid();

/** 出场来源：manual 手动（复用 roleMarks 手动入口）/ roleMark 标记 / anchor 锚点 */
export const appearanceSourceSchema = z.enum(['manual', 'roleMark', 'anchor']);
export type AppearanceSource = z.infer<typeof appearanceSourceSchema>;

/**
 * 关系生效区间字段（技术方案 §3.2）：
 * valid_from_position / valid_to_position 由章节 position 生成，可为空（开篇/当前）。
 * valid_from_position 缺省为 1（开篇）；valid_to 为空表示当前。
 */
export const relationTemporalFieldsSchema = z
  .object({
    work_id: id,
    source_id: id,
    target_id: id,
    type_id: id,
    pair_key: z.string().trim().min(1).max(80),
    valid_from_position: z.number().int().positive().nullable().optional(),
    valid_to_position: z.number().int().positive().nullable().optional(),
    change_reason: z.string().trim().min(1).max(100).optional()
  })
  .strict()
  .refine(
    (value) =>
      value.valid_to_position === undefined ||
      value.valid_to_position === null ||
      value.valid_from_position === undefined ||
      value.valid_from_position === null ||
      value.valid_from_position <= value.valid_to_position,
    { message: '起始章节不得晚于结束章节', path: ['valid_from_position'] }
  );
export type RelationTemporalFields = z.infer<typeof relationTemporalFieldsSchema>;

/** 区间修正（PATCH relations/:id）：只允许时序字段，改称谓等走既有端点 */
export const relationTemporalPatchSchema = z
  .object({
    valid_to_position: z.number().int().positive().nullable().optional(),
    change_reason: z.string().trim().min(1).max(100).optional()
  })
  .strict();
export type RelationTemporalPatch = z.infer<typeof relationTemporalPatchSchema>;

/**
 * 新建时序关系（POST characters/:characterId/relations）：
 * source 由路径 characterId 指定，故 body 只含 target 与区间信息。
 */
export const createTemporalRelationRequestSchema = z
  .object({
    target_id: id,
    type_id: id,
    label: z.string().trim().min(1).max(40).optional(),
    reverse_label: z.string().trim().max(40).nullable().optional(),
    valid_from_position: z.number().int().positive().nullable().optional(),
    valid_to_position: z.number().int().positive().nullable().optional(),
    change_reason: z.string().trim().min(1).max(100).optional()
  })
  .strict()
  .refine(
    (value) =>
      value.valid_to_position === undefined ||
      value.valid_to_position === null ||
      value.valid_from_position === undefined ||
      value.valid_from_position === null ||
      value.valid_from_position <= value.valid_to_position,
    { message: '起始章节不得晚于结束章节', path: ['valid_from_position'] }
  );
export type CreateTemporalRelationRequest = z.infer<typeof createTemporalRelationRequestSchema>;

/** cast 查询：按章节投影（不新增章节数组列） */
export const castQuerySchema = z
  .object({
    chapter_id: id.optional()
  })
  .strict();
export type CastQuery = z.infer<typeof castQuerySchema>;

/**
 * 出场记录写入（T07）：source 三选一，手动来源默认 manual 且 confidence 固定为 1。
 * 手动标记复用 roleMarks 入口，不新增第三个手工入口，故本 schema 仅作服务层入参。
 */
export const recordAppearanceRequestSchema = z
  .object({
    character_id: id,
    source: appearanceSourceSchema.default('manual'),
    confidence: z.number().min(0).max(1).optional()
  })
  .strict();
export type RecordAppearanceRequest = z.infer<typeof recordAppearanceRequestSchema>;
/** 写入入参（input 侧）：source 有默认值，调用方可省略 */
export type RecordAppearanceInput = z.input<typeof recordAppearanceRequestSchema>;

/** cast 单条：source + confidence 用于追溯来源，name 用于稳定排序与展示 */
export const castEntrySchema = z.object({
  character_id: id,
  name: z.string().trim().min(1).max(60),
  source: appearanceSourceSchema,
  confidence: z.number().min(0).max(1)
});
export type CastEntry = z.infer<typeof castEntrySchema>;

/** 章节 cast 投影：按 confidence 倒序、再按姓名稳定排序（服务层保证） */
export const castResponseSchema = z.object({
  chapter_id: id,
  entries: z.array(castEntrySchema)
});
export type CastResponse = z.infer<typeof castResponseSchema>;

/**
 * W20 T04 角色卡「最近出场」：以 chapter_character_appearances 为权威数据源，
 * 按全书章序（卷序 → 章序）倒序取最近 5 章；同章多条来源取最早出现时间。
 */
const timestamp = z.string().datetime();

export const characterRecentAppearanceSchema = z
  .object({
    chapter_id: id,
    chapter_title: z.string().trim().min(1).max(200),
    chapter_position: z.number().int().nonnegative(),
    source: appearanceSourceSchema,
    seen_at: timestamp
  })
  .strict();
export type CharacterRecentAppearance = z.infer<typeof characterRecentAppearanceSchema>;

export const characterRecentAppearancesSchema = z
  .object({
    character_id: id,
    items: z.array(characterRecentAppearanceSchema).max(5)
  })
  .strict();
export type CharacterRecentAppearances = z.infer<typeof characterRecentAppearancesSchema>;
