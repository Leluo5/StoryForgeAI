import { z } from 'zod';

// M3c-6 T21 读者反馈闭环契约（读者反馈闭环设计 §4–§5）
// 信号：追读下滑 / 留存 / 弃坑 / 情绪 / 纯备注；数值范围服务层按类型再校验（§4.2）。

const id = z.string().uuid();
const timestamp = z.string().datetime({ offset: true });

export const READER_SIGNAL_KINDS = ['drop_rate', 'retention', 'abandon_rate', 'sentiment', 'note'] as const;
export const readerSignalKindSchema = z.enum(READER_SIGNAL_KINDS);
export type ReaderSignalKind = z.infer<typeof readerSignalKindSchema>;

export const READER_FEEDBACK_MAX_LINKS = 500;
export const READER_FEEDBACK_MAX_SPAN = 200;
export const READER_FEEDBACK_NOTE_MAX = 500;

const metricValue = z.number().min(-100).max(100).nullable();
const sampleSize = z.number().int().positive().nullable();

export const readerFeedbackLinkSchema = z
  .object({
    id,
    entry_id: id,
    start_chapter_id: id,
    end_chapter_id: id.nullable(),
    truncated: z.boolean(),
    signal_kind: readerSignalKindSchema,
    metric_value: metricValue,
    sample_size: sampleSize,
    note: z.string().max(READER_FEEDBACK_NOTE_MAX),
    created_at: timestamp,
    updated_at: timestamp
  })
  .strict();
export type ReaderFeedbackLink = z.infer<typeof readerFeedbackLinkSchema>;

export const createReaderFeedbackLinkRequestSchema = z
  .object({
    entry_id: id,
    start_chapter_id: id,
    end_chapter_id: id.nullable().optional(),
    signal_kind: readerSignalKindSchema,
    metric_value: metricValue.optional(),
    sample_size: sampleSize.optional(),
    note: z.string().max(READER_FEEDBACK_NOTE_MAX).default('')
  })
  .strict()
  .superRefine((value, ctx) => {
    const hasValue = value.metric_value !== null && value.metric_value !== undefined;
    if (value.signal_kind === 'note' && hasValue) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['metric_value'], message: '纯备注不能带数值' });
    }
    if (value.signal_kind !== 'note' && !hasValue) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['metric_value'], message: '该信号必须带数值' });
    }
  });
export type CreateReaderFeedbackLinkRequest = z.infer<typeof createReaderFeedbackLinkRequestSchema>;

export const updateReaderFeedbackLinkRequestSchema = z
  .object({
    start_chapter_id: id.optional(),
    end_chapter_id: id.nullable().optional(),
    signal_kind: readerSignalKindSchema.optional(),
    metric_value: metricValue.optional(),
    sample_size: sampleSize.optional(),
    note: z.string().max(READER_FEEDBACK_NOTE_MAX).optional(),
    // RF-13：重新确认区间后清除失效标记
    truncated: z.boolean().optional()
  })
  .strict();
export type UpdateReaderFeedbackLinkRequest = z.infer<typeof updateReaderFeedbackLinkRequestSchema>;

export const readerFeedbackListQuerySchema = z
  .object({
    from_chapter_id: id.optional(),
    to_chapter_id: id.optional(),
    signal_kind: readerSignalKindSchema.optional(),
    entry_id: id.optional()
  })
  .strict();
export type ReaderFeedbackListQuery = z.infer<typeof readerFeedbackListQuerySchema>;

export const readerFeedbackSummaryQuerySchema = z
  .object({
    from_chapter_id: id.optional(),
    to_chapter_id: id.optional(),
    signal_kind: readerSignalKindSchema.optional()
  })
  .strict();
export type ReaderFeedbackSummaryQuery = z.infer<typeof readerFeedbackSummaryQuerySchema>;

export const readerFeedbackListResponseSchema = z.object({
  links: z.array(readerFeedbackLinkSchema)
});
export type ReaderFeedbackListResponse = z.infer<typeof readerFeedbackListResponseSchema>;

export const readerChapterSummarySchema = z
  .object({
    chapter_id: id,
    title: z.string(),
    volume_title: z.string(),
    order: z.number().int().nonnegative(),
    drop_rate: z.number().nullable(),
    retention: z.number().nullable(),
    abandon_rate: z.number().nullable(),
    sentiment: z.number().nullable(),
    feedback_count: z.number().int().nonnegative(),
    entry_ids: z.array(id)
  })
  .strict();
export type ReaderChapterSummary = z.infer<typeof readerChapterSummarySchema>;

export const readerNegativeRunSchema = z
  .object({
    start_chapter_id: id,
    end_chapter_id: id,
    length: z.number().int().positive()
  })
  .strict();

export const readerFeedbackInsightsSchema = z
  .object({
    // R-01 下滑最大章节；并列取靠前章节
    top_drop_chapter: z.object({ chapter_id: id, value: z.number() }).strict().nullable(),
    // R-02 连续 3 章及以上 sentiment < -30
    negative_runs: z.array(readerNegativeRunSchema),
    // R-03 有正文但无关联的章节
    missing_chapters: z.array(id)
  })
  .strict();
export type ReaderFeedbackInsights = z.infer<typeof readerFeedbackInsightsSchema>;

export const readerFeedbackSummarySchema = z
  .object({
    chapters: z.array(readerChapterSummarySchema),
    insights: readerFeedbackInsightsSchema
  })
  .strict();
export type ReaderFeedbackSummary = z.infer<typeof readerFeedbackSummarySchema>;
