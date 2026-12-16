import { z } from 'zod';
import { plotAnchorSourceSchema } from './plot';

// W25b F4 §2.11 锚点后半程：失效判定 / 重挂 / 解除 / 批量。
// 只补生命周期，不改锚点主模型；事件 append-only，不覆盖历史。

const id = z.string().uuid();
const timestamp = z.string().datetime();

export const PLOT_ANCHOR_EVENT_ACTIONS = ['validate', 'invalidate', 'rebind', 'detach'] as const;
export const PLOT_ANCHOR_EVENT_REASONS = ['paragraph_missing', 'manual_detach', 'manual'] as const;
export const PLOT_ANCHOR_BATCH_LIMIT = 100;

export const plotAnchorEventActionSchema = z.enum(PLOT_ANCHOR_EVENT_ACTIONS);
export const plotAnchorEventReasonSchema = z.enum(PLOT_ANCHOR_EVENT_REASONS);
// 失效原因与事件 reason 同源：段落缺失自动失效 / 手工解除
export const plotAnchorInvalidReasonSchema = z.enum(['paragraph_missing', 'manual_detach']);

export const plotAnchorEventSchema = z.object({
  id,
  anchor_id: id,
  work_id: id,
  action: plotAnchorEventActionSchema,
  from_pid: z.string().trim().max(36).nullable(),
  to_pid: z.string().trim().max(36).nullable(),
  chapter_id: id,
  chapter_version: z.number().int().nonnegative(),
  reason: plotAnchorEventReasonSchema.nullable(),
  actor_id: id,
  created_at: timestamp
});

// 失效锚点列表项：带上章节标题与节点标题，前端无需二次查询即可定位
export const plotAnchorLifecycleItemSchema = z.object({
  id,
  work_id: id,
  node_id: id,
  node_title: z.string().max(200),
  chapter_id: id,
  chapter_title: z.string().max(200),
  chapter_version: z.number().int().nonnegative(),
  paragraph_pid: z.string().trim().min(1).max(36),
  excerpt: z.string().max(120),
  status: z.enum(['active', 'invalid']),
  invalid_reason: plotAnchorInvalidReasonSchema.nullable(),
  source: plotAnchorSourceSchema.default('manual'),
  // W25b：失效时间 / 最近校验时间 / 校验时的章节版本（旧行为不写，可为空）
  invalidated_at: timestamp.nullable(),
  last_verified_at: timestamp.nullable(),
  verified_chapter_version: z.number().int().nonnegative().nullable(),
  created_at: timestamp
});

export const plotAnchorLifecycleQuerySchema = z.object({
  status: z.enum(['active', 'invalid']).optional(),
  chapterId: id.optional()
});

export const plotAnchorLifecycleListResponseSchema = z.object({
  anchors: z.array(plotAnchorLifecycleItemSchema)
});

export const rebindPlotAnchorRequestSchema = z.object({
  paragraph_pid: z.string().trim().min(1).max(36),
  // 不传则保留原摘要
  excerpt: z.string().max(120).optional(),
  // 显式指定章节时校验必须与锚点原章节一致（跨章重挂 409）；不传按锚点原章节处理
  chapter_id: id.optional()
});

export const detachPlotAnchorRequestSchema = z.object({
  reason: z.literal('manual_detach').optional().default('manual_detach')
});

export const batchPlotAnchorRequestSchema = z
  .object({
    action: z.enum(['rebind', 'detach']),
    anchor_ids: z.array(id).min(1).max(PLOT_ANCHOR_BATCH_LIMIT),
    paragraph_pid: z.string().trim().min(1).max(36).optional(),
    excerpt: z.string().max(120).optional()
  })
  .refine((value) => value.action !== 'rebind' || Boolean(value.paragraph_pid), {
    message: '批量重挂必须提供目标段落',
    path: ['paragraph_pid']
  });

export const plotAnchorMutationResponseSchema = z.object({
  anchor: plotAnchorLifecycleItemSchema,
  event: plotAnchorEventSchema
});

export const batchPlotAnchorResponseSchema = z.object({
  updated: z.number().int().nonnegative(),
  skipped: z.number().int().nonnegative(),
  anchor_ids: z.array(id)
});

export type PlotAnchorEventAction = z.infer<typeof plotAnchorEventActionSchema>;
export type PlotAnchorEvent = z.infer<typeof plotAnchorEventSchema>;
export type PlotAnchorLifecycleItem = z.infer<typeof plotAnchorLifecycleItemSchema>;
export type PlotAnchorLifecycleQuery = z.infer<typeof plotAnchorLifecycleQuerySchema>;
export type RebindPlotAnchorRequest = z.infer<typeof rebindPlotAnchorRequestSchema>;
export type DetachPlotAnchorRequest = z.infer<typeof detachPlotAnchorRequestSchema>;
export type BatchPlotAnchorRequest = z.infer<typeof batchPlotAnchorRequestSchema>;
export type BatchPlotAnchorResponse = z.infer<typeof batchPlotAnchorResponseSchema>;
