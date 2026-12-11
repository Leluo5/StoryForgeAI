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

/** cast 查询：按章节投影（不新增章节数组列） */
export const castQuerySchema = z
  .object({
    chapter_id: id.optional()
  })
  .strict();
export type CastQuery = z.infer<typeof castQuerySchema>;
