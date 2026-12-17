import { z } from 'zod';

// M-Ed-6 正文批注与知识引用 · 统一批注读模型（设计 02 §2.1 / §四）
// 边界：
//   - 服务端只做 state/权限过滤与截断，不解析 ProseMirror 位置、不算段落计数（客户端做）；
//   - quote / before / after 各截断 120 字；完整锚点只在 re-anchor 写路径读取；
//   - kind 与 source.type 的对应关系由服务层断言（不放进 JSON Schema 跨字段约束）。

const id = z.string().uuid();

/** 单条批注读模型上限（设计 §2.1：单条 ≤1KB） */
export const ANNOTATION_QUOTE_MAX = 120;
/** 单章聚合上限；超出截断并返回 truncated=true（设计 §4.2 规则 4） */
export const CHAPTER_ANNOTATIONS_MAX = 1000;

export const annotationKindSchema = z.enum([
  'comment',
  'character_mark',
  'plot_anchor',
  'foreshadow',
  'knowledge_citation',
  'consistency',
  'author_note'
]);
export type AnnotationKind = z.infer<typeof annotationKindSchema>;

export const annotationStateSchema = z.enum([
  'active',
  'invalid',
  'orphaned',
  'detached',
  'source_missing',
  'hidden'
]);
export type AnnotationState = z.infer<typeof annotationStateSchema>;

export const annotationPrioritySchema = z.enum(['P0', 'P1', 'P2', 'P3']);
export type AnnotationPriority = z.infer<typeof annotationPrioritySchema>;

export const annotationFormSchema = z.enum(['inline', 'gutter', 'rail']);
export type AnnotationForm = z.infer<typeof annotationFormSchema>;

export const annotationSourceTypeSchema = z.enum([
  'comment_thread',
  'character',
  'plot_node',
  'knowledge_entry',
  'foreshadow',
  'finding',
  'note'
]);
export type AnnotationSourceType = z.infer<typeof annotationSourceTypeSchema>;

/** 跳转目标：surface 为前端路由面，id 为目标实体/线程 id */
export const annotationJumpSchema = z
  .object({
    surface: z.enum(['comment', 'character', 'plot', 'knowledge', 'foreshadow', 'consistency', 'note']),
    id
  })
  .strict();
export type AnnotationJump = z.infer<typeof annotationJumpSchema>;

export const annotationSourceSchema = z
  .object({
    type: annotationSourceTypeSchema,
    id,
    label: z.string().max(200),
    status: z.string().max(32),
    jump: annotationJumpSchema
  })
  .strict();
export type AnnotationSource = z.infer<typeof annotationSourceSchema>;

// 锚点：段落 / 文档或段内区间 / 整章
export const annotationParagraphAnchorSchema = z
  .object({
    type: z.literal('paragraph'),
    pid: id,
    excerpt: z.string().max(ANNOTATION_QUOTE_MAX).default('')
  })
  .strict();

const annotationRangeAnchorBaseSchema = z
  .object({
    type: z.literal('range'),
    offsetBase: z.enum(['doc', 'paragraph']),
    start_pid: id.nullable().optional(),
    end_pid: id.nullable().optional(),
    start: z.number().int().nonnegative(),
    end: z.number().int().nonnegative(),
    quote: z.string().max(ANNOTATION_QUOTE_MAX).optional(),
    before: z.string().max(ANNOTATION_QUOTE_MAX).optional(),
    after: z.string().max(ANNOTATION_QUOTE_MAX).optional(),
    version: z.number().int().nonnegative()
  })
  .strict();

function assertRangeOrder(
  anchor: { start: number; end: number },
  ctx: z.RefinementCtx
): void {
  if (anchor.end < anchor.start) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'end 必须不小于 start', path: ['end'] });
  }
}

export const annotationRangeAnchorSchema = annotationRangeAnchorBaseSchema.superRefine(assertRangeOrder);

export const annotationChapterAnchorSchema = z
  .object({
    type: z.literal('chapter'),
    excerpt: z.string().max(ANNOTATION_QUOTE_MAX).optional()
  })
  .strict();

export const annotationAnchorSchema = z
  .discriminatedUnion('type', [
    annotationParagraphAnchorSchema,
    annotationRangeAnchorBaseSchema,
    annotationChapterAnchorSchema
  ])
  .superRefine((anchor, ctx) => {
    // discriminatedUnion 不接受 ZodEffects 分支，区间顺序在联合层统一校验
    if (anchor.type === 'range') assertRangeOrder(anchor, ctx);
  });
export type AnnotationAnchor = z.infer<typeof annotationAnchorSchema>;

export const annotationRefSchema = z
  .object({
    id,
    kind: annotationKindSchema,
    chapter_id: id,
    anchor: annotationAnchorSchema,
    source: annotationSourceSchema,
    state: annotationStateSchema,
    stale: z.boolean(),
    priority: annotationPrioritySchema,
    form: annotationFormSchema,
    updated_at: z.string().datetime()
  })
  .strict();
export type AnnotationRef = z.infer<typeof annotationRefSchema>;

/** 聚合读取 query：kinds/state 逗号分隔；未传 kinds 表示全部（服务端按白名单过滤） */
export const chapterAnnotationsQuerySchema = z
  .object({
    kinds: z.string().max(200).optional(),
    state: z.string().max(120).optional(),
    includeResolved: z
      .union([z.boolean(), z.enum(['true', 'false', '1', '0'])])
      .optional()
  })
  .strict();
export type ChapterAnnotationsQuery = z.infer<typeof chapterAnnotationsQuerySchema>;

/** 聚合读取响应（partial=true 表示某类适配器失败，warnings 说明原因） */
export const chapterAnnotationsResponseSchema = z
  .object({
    chapter_id: id,
    chapter_version: z.number().int().nonnegative(),
    partial: z.boolean(),
    truncated: z.boolean(),
    warnings: z.array(z.string().max(200)).max(20).optional(),
    annotations: z.array(annotationRefSchema).max(CHAPTER_ANNOTATIONS_MAX)
  })
  .strict();
export type ChapterAnnotationsResponse = z.infer<typeof chapterAnnotationsResponseSchema>;

/** kind → source.type 唯一映射（服务层断言用，导出常量避免前后端各写一份） */
export const ANNOTATION_KIND_SOURCE: Record<AnnotationKind, AnnotationSourceType> = {
  comment: 'comment_thread',
  character_mark: 'character',
  plot_anchor: 'plot_node',
  foreshadow: 'foreshadow',
  knowledge_citation: 'knowledge_entry',
  consistency: 'finding',
  author_note: 'note'
};
