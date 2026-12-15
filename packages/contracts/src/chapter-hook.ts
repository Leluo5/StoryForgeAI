import { z } from 'zod';

// M3c-6 T01 章末钩子台账契约（设计见 docs/01-产品与设计/章末钩子台账设计.md §3.1/§3.2/§4.1）
// 覆盖：钩子类型 / 强度 / 状态枚举、响应形状、新建与修改请求。
// 只定义形状与取值区间；状态机校验、槽位分配、体检规则在 apps/api 侧（T02 及以后）。

const id = z.string().uuid();
const timestamp = z.string().datetime();

// ───────────────────────────── 枚举 ─────────────────────────────

/** 钩子类型：信息差 / 危机 / 情感 / 反转 / 其他（设计 §3.2） */
export const CHAPTER_HOOK_TYPES = ['info_gap', 'crisis', 'emotion', 'twist', 'other'] as const;
export const chapterHookTypeSchema = z.enum(CHAPTER_HOOK_TYPES);
export type ChapterHookType = z.infer<typeof chapterHookTypeSchema>;

/** 钩子状态：计划中 / 已埋设 / 已回收 / 已放弃（设计 §3.2/§5.1） */
export const CHAPTER_HOOK_STATUSES = ['planned', 'planted', 'paid', 'dropped'] as const;
export const chapterHookStatusSchema = z.enum(CHAPTER_HOOK_STATUSES);
export type ChapterHookStatus = z.infer<typeof chapterHookStatusSchema>;

/** 强度：弱 / 中 / 强 1–3，用于节奏体检（设计 §3.2） */
export const chapterHookStrengthSchema = z.number().int().min(1).max(3);
export type ChapterHookStrength = z.infer<typeof chapterHookStrengthSchema>;

/** 章内槽位上限：服务端分配最小空闲槽位，UNIQUE (chapter_id, slot) 在库层兜底（设计 §3.2） */
export const CHAPTER_HOOK_SLOT_MAX = 3;

// ───────────────────────────── 响应 ─────────────────────────────

/**
 * 章末钩子记录（读路径响应形状，字段与设计 §4.1 完全一致）。
 * slot 由服务端分配，不接受客户端传入；note ≤500 字，不存正文。
 */
export const chapterHookSchema = z
  .object({
    id,
    chapter_id: id,
    slot: z.number().int().min(1).max(CHAPTER_HOOK_SLOT_MAX),
    hook_type: chapterHookTypeSchema,
    strength: chapterHookStrengthSchema,
    status: chapterHookStatusSchema,
    payoff_chapter_id: id.nullable(),
    note: z.string().max(500),
    created_at: timestamp,
    updated_at: timestamp
  })
  .strict();
export type ChapterHook = z.infer<typeof chapterHookSchema>;

// ───────────────────────────── 请求 ─────────────────────────────

/**
 * 新建钩子请求（POST /works/:workId/chapters/:chapterId/hooks）。
 * slot 由服务端分配，不接受客户端传入（设计 §4.1）。
 */
export const chapterHookCreateRequestSchema = z
  .object({
    hook_type: chapterHookTypeSchema,
    strength: chapterHookStrengthSchema,
    payoff_chapter_id: id.optional(),
    note: z.string().max(500).optional()
  })
  .strict();
export type ChapterHookCreateRequest = z.infer<typeof chapterHookCreateRequestSchema>;

/**
 * 修改钩子请求（PATCH .../hooks/:hookId）。
 * 字段全部可选，至少一项；confirm 用于 paid / dropped → planted 重新打开（设计 §5.1）。
 * 至少一项由 refine 断言（含 confirm 自身的场景），空补丁返回 400。
 */
export const chapterHookPatchRequestSchema = z
  .object({
    hook_type: chapterHookTypeSchema.optional(),
    strength: chapterHookStrengthSchema.optional(),
    status: chapterHookStatusSchema.optional(),
    payoff_chapter_id: id.nullable().optional(),
    note: z.string().max(500).optional(),
    confirm: z.boolean().optional()
  })
  .strict()
  .refine((value) => Object.keys(value).length > 0, {
    message: '至少修改一项'
  });
export type ChapterHookPatchRequest = z.infer<typeof chapterHookPatchRequestSchema>;

// ───────────────────────────── 体检 ─────────────────────────────

/** 体检严重度：错误 / 警告 / 提示（设计 §5.2，技术方案 §5.3） */
export const chapterHookSeveritySchema = z.enum(['error', 'warning', 'info']);
export type ChapterHookSeverity = z.infer<typeof chapterHookSeveritySchema>;

/**
 * 体检问题项（设计 §4.1 / §5.2）。
 * code 前缀 HK-01–HK-06；chapter_id / hook_id 按规则携带，供前端跳转。
 */
export const chapterHookCheckupIssueSchema = z
  .object({
    code: z.string().min(1),
    severity: chapterHookSeveritySchema,
    chapter_id: z.string().uuid().nullable(),
    hook_id: z.string().uuid().nullable(),
    message: z.string().min(1)
  })
  .strict();
export type ChapterHookCheckupIssue = z.infer<typeof chapterHookCheckupIssueSchema>;

/** 体检汇总：问题总数与各级别计数（设计 §5.2，体检只读不改数据） */
export const chapterHookCheckupSummarySchema = z
  .object({
    total: z.number().int().min(0),
    errors: z.number().int().min(0),
    warnings: z.number().int().min(0),
    infos: z.number().int().min(0)
  })
  .strict();
export type ChapterHookCheckupSummary = z.infer<typeof chapterHookCheckupSummarySchema>;

/**
 * 节奏与回收体检响应（GET /works/:workId/hooks/checkup）。
 * issues 按章序升序；planned / dropped 不参与 HK-01 / HK-02，缺章序章不参与连续判断（设计 §5.3）。
 */
export const chapterHookCheckupResponseSchema = z
  .object({
    issues: z.array(chapterHookCheckupIssueSchema),
    summary: chapterHookCheckupSummarySchema
  })
  .strict();
export type ChapterHookCheckupResponse = z.infer<typeof chapterHookCheckupResponseSchema>;

// ───────────────────────────── 列表查询 ─────────────────────────────

/**
 * 作品级钩子列表查询（GET /works/:workId/hooks）。
 * status / type / strength 均为可选过滤；不传返回全部。
 */
export const chapterHookListQuerySchema = z
  .object({
    status: chapterHookStatusSchema.optional(),
    type: chapterHookTypeSchema.optional(),
    // query 参数经 URL 传输是字符串，需 coerce 为数字（与全仓 ai-task / knowledge 分页参数惯例一致）
    strength: z.coerce.number().int().min(1).max(3).optional()
  })
  .strict();
export type ChapterHookListQuery = z.infer<typeof chapterHookListQuerySchema>;
