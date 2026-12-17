import { z } from 'zod';

// W25a F1 §2.8 伏笔台账：把「埋了什么、准备在哪收、现在收没收」变成可查询台账。
// 口径（产品已确认）：
//   - 单作品硬上限 500 条，超出 409 且界面引导清理；
//   - 逾期按全书跨卷最大章节 position 计算，含空章与未发布章，不缓存旧顺序；
//   - 事件 append-only，章节删除只置空 chapter_id 并保留标题快照。

const id = z.string().uuid();
const timestamp = z.string().datetime();

/** 单作品伏笔硬上限（设计 §2.5，产品口径 10） */
export const FORESHADOW_LIMIT = 500;
export const FORESHADOW_TITLE_MAX = 120;
export const FORESHADOW_SUMMARY_MAX = 300;
export const FORESHADOW_NOTE_MAX = 300;

export const FORESHADOW_IMPORTANCE = ['P0', 'P1', 'P2'] as const;
export const FORESHADOW_STATUS = ['planted', 'reinforced', 'paid_off', 'abandoned'] as const;
/** 事件类型：planted 由建伏笔事务写入，追加接口只允许后三种 */
export const FORESHADOW_EVENT_KINDS = ['planted', 'reinforced', 'paid_off', 'abandoned'] as const;
export const FORESHADOW_APPEND_KINDS = ['reinforced', 'paid_off', 'abandoned'] as const;

export const foreshadowImportanceSchema = z.enum(FORESHADOW_IMPORTANCE);
export const foreshadowStatusSchema = z.enum(FORESHADOW_STATUS);
export const foreshadowEventKindSchema = z.enum(FORESHADOW_EVENT_KINDS);
export const foreshadowAppendKindSchema = z.enum(FORESHADOW_APPEND_KINDS);

export const foreshadowSchema = z.object({
  id,
  work_id: id,
  /** 关联剧情节点，可空；节点删除时置空（不连带删伏笔） */
  node_id: id.nullable(),
  title: z.string().trim().min(1).max(FORESHADOW_TITLE_MAX),
  summary: z.string().max(FORESHADOW_SUMMARY_MAX),
  importance: foreshadowImportanceSchema,
  status: foreshadowStatusSchema,
  expected_payoff_chapter_id: id.nullable(),
  /** 计划回收章标题（前端展示；章删后为 null） */
  expected_payoff_chapter_title: z.string().max(200).nullable(),
  /** 是否逾期：计划回收章序 < 全书最大章序，且状态仍为 planted / reinforced */
  overdue: z.boolean(),
  /** 逾期章数（按全书章序差；未逾期为 0） */
  overdue_chapters: z.number().int().nonnegative(),
  created_by: id,
  version: z.number().int().nonnegative(),
  created_at: timestamp,
  updated_at: timestamp
});
export type Foreshadow = z.infer<typeof foreshadowSchema>;

export const foreshadowEventSchema = z.object({
  id,
  foreshadow_id: id,
  kind: foreshadowEventKindSchema,
  chapter_id: id.nullable(),
  /** 章节删除后仍能显示「在哪一章」 */
  chapter_title_snapshot: z.string().max(200),
  paragraph_pid: z.string().trim().max(36).nullable(),
  note: z.string().max(FORESHADOW_NOTE_MAX),
  created_by: id,
  created_at: timestamp
});
export type ForeshadowEvent = z.infer<typeof foreshadowEventSchema>;

export const foreshadowListQuerySchema = z.object({
  status: foreshadowStatusSchema.optional(),
  /** 只看落在某章的伏笔事件（埋设或回收章） */
  chapterId: id.optional(),
  /** true 只返回逾期 */
  overdue: z.enum(['true', 'false']).optional(),
  q: z.string().trim().max(120).optional()
});
export type ForeshadowListQuery = z.infer<typeof foreshadowListQuerySchema>;

export const foreshadowListResponseSchema = z.object({
  foreshadows: z.array(foreshadowSchema),
  total: z.number().int().nonnegative(),
  limit: z.number().int().positive()
});
export type ForeshadowListResponse = z.infer<typeof foreshadowListResponseSchema>;

export const foreshadowCreateRequestSchema = z.object({
  title: z.string().trim().min(1).max(FORESHADOW_TITLE_MAX),
  summary: z.string().trim().max(FORESHADOW_SUMMARY_MAX).optional(),
  importance: foreshadowImportanceSchema.optional().default('P1'),
  node_id: id.optional(),
  /** 埋设章；不传则不写章节快照（例如从检查器直接登记） */
  chapter_id: id.optional(),
  expected_payoff_chapter_id: id.optional(),
  /** 首条 planted 事件说明 */
  note: z.string().trim().max(FORESHADOW_NOTE_MAX).optional()
});
export type ForeshadowCreateRequest = z.infer<typeof foreshadowCreateRequestSchema>;

export const foreshadowPatchRequestSchema = z.object({
  title: z.string().trim().min(1).max(FORESHADOW_TITLE_MAX).optional(),
  summary: z.string().trim().max(FORESHADOW_SUMMARY_MAX).optional(),
  importance: foreshadowImportanceSchema.optional(),
  /** 传 null 表示清空计划回收章（清空后不再判逾期） */
  expected_payoff_chapter_id: id.nullable().optional()
});
export type ForeshadowPatchRequest = z.infer<typeof foreshadowPatchRequestSchema>;

export const foreshadowEventCreateRequestSchema = z
  .object({
    kind: foreshadowAppendKindSchema,
    chapter_id: id.optional(),
    chapter_title_snapshot: z.string().trim().max(200).optional(),
    paragraph_pid: z.string().trim().min(1).max(36).optional(),
    note: z.string().trim().max(FORESHADOW_NOTE_MAX).optional()
  })
  .refine((value) => value.kind !== 'abandoned' || Boolean(value.note && value.note.length > 0), {
    message: '放弃伏笔必须填写说明',
    path: ['note']
  });
export type ForeshadowEventCreateRequest = z.infer<typeof foreshadowEventCreateRequestSchema>;

export const foreshadowMutationResponseSchema = z.object({
  foreshadow: foreshadowSchema,
  event: foreshadowEventSchema
});
export type ForeshadowMutationResponse = z.infer<typeof foreshadowMutationResponseSchema>;

export const foreshadowEventsResponseSchema = z.object({
  events: z.array(foreshadowEventSchema)
});
export type ForeshadowEventsResponse = z.infer<typeof foreshadowEventsResponseSchema>;

export const foreshadowDeleteResponseSchema = z.object({
  deleted: z.boolean()
});
export type ForeshadowDeleteResponse = z.infer<typeof foreshadowDeleteResponseSchema>;
