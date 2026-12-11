import { z } from 'zod';

// RA-3 T01 双层来源与绑定契约（技术方案 §2.2、§2.3、§2.4）
// 覆盖：绑定模式、覆盖字段白名单、设置绑定、差异报告。
// 服务端与契约类型对齐（BindingMode / ProfileOverrideField / ProfileDiffEntry）。

const id = z.string().uuid();

/** 绑定模式：global 只读全局，instance 只读覆盖，merged 全局 + 覆盖（默认） */
export const bindingModeSchema = z.enum(['global', 'instance', 'merged']);
export type BindingMode = z.infer<typeof bindingModeSchema>;

/**
 * 覆盖白名单（技术方案 §2.2）：七字段可覆盖。
 * arc 与 key_quotes 首版只读全局，不入白名单。
 */
export const profileOverrideFieldSchema = z.enum([
  'name',
  'identity',
  'background',
  'personality',
  'speech_style',
  'abilities',
  'notes'
]);
export type ProfileOverrideField = z.infer<typeof profileOverrideFieldSchema>;

/**
 * 覆盖值白名单对象：逐字段长度与知识库 character 条目、作品角色行对齐，
 * 避免超大 payload 绕过服务端校验（覆盖 JSONB 整体上限 16 KB 由 DB CHECK 兜底）。
 */
export const profileOverridesSchema = z
  .object({
    name: z.string().trim().min(1).max(60).optional(),
    identity: z.string().trim().max(80).optional(),
    background: z.string().trim().max(400).optional(),
    personality: z.string().trim().max(2000).optional(),
    speech_style: z.string().trim().max(4000).optional(),
    abilities: z.array(z.string().trim().max(200)).max(20).optional(),
    notes: z.string().trim().max(20000).optional()
  })
  .strict();
export type ProfileOverrides = z.infer<typeof profileOverridesSchema>;

/**
 * 设置绑定请求（PUT profile-binding）：
 * binding_mode 默认 merged；source_character_id 可空（纯作品角色）；
 * overrides 只允许白名单键；clear_overrides 显式清除覆盖键（与「写 null」语义分离）。
 */
export const setProfileBindingSchema = z
  .object({
    binding_mode: bindingModeSchema.default('merged'),
    source_character_id: id.nullable().optional(),
    overrides: profileOverridesSchema.optional(),
    clear_overrides: z.array(profileOverrideFieldSchema).max(7).optional()
  })
  .strict();
export type SetProfileBinding = z.infer<typeof setProfileBindingSchema>;

/** 差异报告单字段（GET profile-diff）：逐字段可解释 */
export const profileDiffSchema = z
  .object({
    field: z.string().trim().min(1).max(40),
    global_value: z.union([z.string(), z.array(z.string()), z.null()]),
    instance_value: z.union([z.string(), z.array(z.string()), z.null()]),
    effective_value: z.union([z.string(), z.array(z.string()), z.null()]),
    source: z.enum(['global', 'override', 'absent'])
  })
  .strict();
export type ProfileDiffEntry = z.infer<typeof profileDiffSchema>;
