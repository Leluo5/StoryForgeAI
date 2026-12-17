import { z } from 'zod';
import { chapterSummarySchema, volumeSchema } from './writing';

// ============================================================================
// W21 章节导航七项 · 契约
// 依据：docs/01-产品与设计/章节导航强化设计.md
// 切片：健康度（导航聚合 + 元信息）、树内搜索、批量与结构操作、跨模块联动。
// 边界：
//   - 导航聚合独立于 /tree，避免章节列表背计数（设计 §一）。
//   - 批量操作单请求、服务端事务、全成或全败（设计 §五）。
//   - 搜索只读，不触发全文索引重建；正文命中上限 50 条（设计 §四）。
// ============================================================================

const id = z.string().uuid();
const timestamp = z.string().datetime();

/** 章节阶段（设计 §2.2）：作者工作流阶段，不与会话修订态混用 */
export const chapterStageSchema = z.enum(['draft', 'revising', 'pending_publish', 'published']);
export type ChapterStage = z.infer<typeof chapterStageSchema>;

/** 章节待处理计数（设计 §2.2）：修订 / 待办 / 评论各一组，一次聚合查询 */
/** 每行最多 2 个徽标（M3c-9 技术方案 §1.3 / §五） */
export const NAV_BADGE_MAX = 2;
/** 正文检索上限与每组默认展示条数（M3c-9 技术方案 §三） */
export const NAV_SEARCH_LIMIT = 50;
export const NAV_SEARCH_GROUP_DEFAULT = 10;
/** 最近访问条数（M3c-9 技术方案 §三） */
export const NAV_RECENT_MAX = 5;
/** 批量操作单次上限（M3c-9 技术方案 §三） */
export const NAV_BATCH_MAX_IDS = 200;

export const chapterPendingSchema = z.object({
  revisions: z.number().int().nonnegative(),
  todos: z.number().int().nonnegative(),
  comments: z.number().int().nonnegative()
});
export type ChapterPending = z.infer<typeof chapterPendingSchema>;

export const chapterNavigationItemSchema = z.object({
  id,
  volume_id: id,
  title: z.string().min(1).max(200),
  position: z.number().int().nonnegative(),
  stage: chapterStageSchema,
  word_count: z.number().int().nonnegative(),
  word_target: z.number().int().nonnegative(),
  pending: chapterPendingSchema,
  last_edited_at: timestamp.nullable()
});
export type ChapterNavigationItem = z.infer<typeof chapterNavigationItemSchema>;

export const volumeNavigationItemSchema = z.object({
  id,
  title: z.string().min(1).max(120),
  position: z.number().int().nonnegative(),
  chapter_count: z.number().int().nonnegative(),
  word_count: z.number().int().nonnegative(),
  word_target: z.number().int().nonnegative(),
  chapters: z.array(chapterNavigationItemSchema)
});
export type VolumeNavigationItem = z.infer<typeof volumeNavigationItemSchema>;

export const workNavigationResponseSchema = z.object({
  work_id: id,
  volumes: z.array(volumeNavigationItemSchema),
  totals: z.object({
    chapter_count: z.number().int().nonnegative(),
    word_count: z.number().int().nonnegative(),
    word_target: z.number().int().nonnegative()
  })
});
export type WorkNavigationResponse = z.infer<typeof workNavigationResponseSchema>;

// ── T04 树内搜索与跳章 ─────────────────────────────────────────────────────

export const chapterTitleMatchSchema = z.object({
  id,
  title: z.string().min(1).max(200)
});
export type ChapterTitleMatch = z.infer<typeof chapterTitleMatchSchema>;

export const chapterContentMatchSchema = z.object({
  id,
  title: z.string().min(1).max(200),
  /** 命中段落上下文（命中词前后各 20 字） */
  snippet: z.string(),
  /** 命中词在段落纯文本中的偏移 */
  offset: z.number().int().nonnegative(),
  /** 命中段落 pid；前端可用 ?pid= 直接定位并高亮（M3c-9 方案 §三 body 字段的补充） */
  paragraph_pid: z.string().min(1).max(64).optional()
});
export type ChapterContentMatch = z.infer<typeof chapterContentMatchSchema>;

export const chapterSearchResponseSchema = z.object({
  query: z.string(),
  /** 标题命中分组（M3c-9 技术方案 §三：titles / body） */
  titles: z.array(chapterTitleMatchSchema),
  /** 正文命中分组 */
  body: z.array(chapterContentMatchSchema),
  /** 是否因上限被截断（前端提示「仅显示前 N 条」） */
  truncated: z.object({ titles: z.boolean(), body: z.boolean() })
});
export type ChapterSearchResponse = z.infer<typeof chapterSearchResponseSchema>;

export const chapterSearchQuerySchema = z.object({
  q: z.string().trim().min(1).max(100),
  limit: z.coerce.number().int().min(1).max(NAV_SEARCH_LIMIT).default(NAV_SEARCH_LIMIT)
});
export type ChapterSearchQuery = z.infer<typeof chapterSearchQuerySchema>;

// ── T05 批量与结构操作 ─────────────────────────────────────────────────────

export const chapterBatchActionSchema = z.enum([
  'move_to_volume',
  'rename_sequential',
  'split_volume',
  'merge_chapters'
]);
export type ChapterBatchAction = z.infer<typeof chapterBatchActionSchema>;

const batchIds = z.array(id).min(1).max(NAV_BATCH_MAX_IDS);

/** 移到卷：可选 before_chapter_id 精确插入位置（拖拽排序用） */
export const chapterBatchMovePayloadSchema = z.object({
  volume_id: id,
  before_chapter_id: id.optional()
});

/** 批量重命名：按当前章节顺序连续编号「第 N 章」 */
export const chapterBatchRenamePayloadSchema = z.object({
  start: z.number().int().min(1).max(100_000).default(1)
});

/** 拆卷：把 ids（须同属一卷）按顺序移到新卷，新卷排在源卷之后 */
export const chapterBatchSplitPayloadSchema = z.object({
  title: z.string().trim().min(1).max(120)
});

/** 合并：ids 至少 2 章，按当前顺序合并；target_chapter_id 必须是 ids 之一 */
export const chapterBatchMergePayloadSchema = z.object({
  target_chapter_id: id.optional()
});

export const chapterBatchRequestSchema = z.discriminatedUnion('action', [
  z.object({
    action: z.literal('move_to_volume'),
    ids: batchIds,
    dry_run: z.boolean().default(false),
    payload: chapterBatchMovePayloadSchema
  }),
  z.object({
    action: z.literal('rename_sequential'),
    ids: batchIds,
    dry_run: z.boolean().default(false),
    payload: chapterBatchRenamePayloadSchema.default({ start: 1 })
  }),
  z.object({
    action: z.literal('split_volume'),
    ids: batchIds,
    dry_run: z.boolean().default(false),
    payload: chapterBatchSplitPayloadSchema
  }),
  z.object({
    action: z.literal('merge_chapters'),
    ids: batchIds.min(2),
    dry_run: z.boolean().default(false),
    payload: chapterBatchMergePayloadSchema.default({})
  })
]);
export type ChapterBatchRequest = z.infer<typeof chapterBatchRequestSchema>;

export const chapterBatchPreviewItemSchema = z.object({
  id,
  title: z.string().min(1).max(200)
});
export type ChapterBatchPreviewItem = z.infer<typeof chapterBatchPreviewItemSchema>;

export const chapterBatchFailureSchema = z.object({
  id,
  reason: z.string()
});
export type ChapterBatchFailure = z.infer<typeof chapterBatchFailureSchema>;

export const chapterBatchResponseSchema = z.object({
  action: chapterBatchActionSchema,
  dry_run: z.boolean(),
  /** 变更后仍存在的章节（合并时只含目标章） */
  updated: z.array(chapterSummarySchema),
  /** 全成或全败口径下正常为空数组；保留字段以便前端展示失败原因 */
  failed: z.array(chapterBatchFailureSchema),
  /** 合并时被删除的来源章节 id */
  deleted_ids: z.array(id),
  /** 重命名预览（最多前 5 条）；其它动作返回空数组 */
  preview: z.array(chapterBatchPreviewItemSchema).max(5),
  /** 拆卷时新建的卷 */
  volume: volumeSchema.optional()
});
export type ChapterBatchResponse = z.infer<typeof chapterBatchResponseSchema>;

// ── T06 章节元信息 ─────────────────────────────────────────────────────────

export const chapterMetaPatchRequestSchema = z.object({
  stage: chapterStageSchema.optional(),
  word_target: z.number().int().min(0).max(10_000_000).optional()
}).refine(
  (value) => value.stage !== undefined || value.word_target !== undefined,
  'At least one field is required'
);
export type ChapterMetaPatchRequest = z.infer<typeof chapterMetaPatchRequestSchema>;

export const chapterMetaResponseSchema = z.object({
  id,
  stage: chapterStageSchema,
  word_target: z.number().int().nonnegative(),
  last_edited_at: timestamp.nullable(),
  /** W19 T05：阶段最近变更时间（阶段流水线开关关闭时保持 null） */
  stage_updated_at: timestamp.nullable()
});
export type ChapterMetaResponse = z.infer<typeof chapterMetaResponseSchema>;

// ── W19 T05 章节阶段流水线 ─────────────────────────────────────────────────
// 依据：docs/01-产品与设计/工作台强化设计.md §四。
// 流转规则（确定性，两端共用）：
//   - 进入「已发布」只能从「待定稿」进入（发布需先定稿）；
//   - 离开「已发布」只能退回「待定稿」（撤销发布），不允许直接回草稿；
//   - 其余前后移动均允许（回退由服务端记审计）。
export const CHAPTER_STAGE_ORDER = ['draft', 'revising', 'pending_publish', 'published'] as const;

export function isChapterStageTransitionAllowed(from: ChapterStage, to: ChapterStage): boolean {
  if (from === to) return true;
  if (to === 'published') return from === 'pending_publish';
  if (from === 'published') return to === 'pending_publish';
  return true;
}

/** 阶段流转请求：reason 只进审计，不回写正文 */
export const chapterStagePatchRequestSchema = z.object({
  stage: chapterStageSchema,
  reason: z.string().trim().max(200).optional()
});
export type ChapterStagePatchRequest = z.infer<typeof chapterStagePatchRequestSchema>;

export const chapterStagePatchResponseSchema = z.object({
  id,
  stage: chapterStageSchema,
  previous_stage: chapterStageSchema,
  /** 是否为回退（目标阶段序号小于原阶段） */
  reverted: z.boolean(),
  stage_updated_at: timestamp
});
export type ChapterStagePatchResponse = z.infer<typeof chapterStagePatchResponseSchema>;

// ── T07 跨模块联动 ─────────────────────────────────────────────────────────

export const chapterPlotNodeRefSchema = z.object({
  node_id: id,
  title: z.string(),
  paragraph_pid: z.string().min(1).max(64),
  excerpt: z.string(),
  status: z.enum(['active', 'invalid'])
});
export type ChapterPlotNodeRef = z.infer<typeof chapterPlotNodeRefSchema>;

export const chapterKnowledgeRefSchema = z.object({
  ref_id: id,
  /** 条目 id；来源已物理删除时为空（前端降级为只显示标题） */
  entry_id: id.nullable(),
  title: z.string(),
  entry_type: z.string(),
  ref_status: z.enum(['active', 'source_deleted', 'invalid'])
});
export type ChapterKnowledgeRef = z.infer<typeof chapterKnowledgeRefSchema>;

export const chapterContextResponseSchema = z.object({
  chapter_id: id,
  /** 无锚点时可为空数组（前端降级为「仅跳章节」） */
  plot_nodes: z.array(chapterPlotNodeRefSchema),
  /** 复用作品引用账本，不新建关联表 */
  knowledge_refs: z.array(chapterKnowledgeRefSchema)
});
export type ChapterContextResponse = z.infer<typeof chapterContextResponseSchema>;
