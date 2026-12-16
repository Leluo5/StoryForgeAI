import { z } from 'zod';

// M3c-9 T01 章节导航聚合契约（设计见 docs/01-产品与设计/章节导航强化设计.md §2.2；
// 技术方案见 docs/04-功能交付档案/M3c-9-章节导航/02-技术方案.md §三/§四）
// 覆盖：导航树（卷/章两级）与状态簇字段、徽标数量上限与优先级。
// 字段名沿用设计 §2.2 原样（wordCount / wordTarget / pending / lastEditedAt），
// 与既有 snake_case 契约并存——本段是前端 T02/T06 的唯一字段真源，不另起别名。
// 搜索（T04）、批量（T05）、联动（T07）的契约段随各自任务新增，本文件不预置。

const id = z.string().uuid();
const timestamp = z.string().datetime();

// ───────────────────────────── 枚举与常量 ─────────────────────────────

/** 章节阶段四态；与发布态分列展示（设计 §2.1 / 技术方案 §2.2） */
export const CHAPTER_NAV_STAGES = ['draft', 'revising', 'pending_publish', 'published'] as const;
export const chapterNavStageSchema = z.enum(CHAPTER_NAV_STAGES);
export type ChapterNavStage = z.infer<typeof chapterNavStageSchema>;

/** 导航节点类型：卷或章（设计 §2.2「id / title / type：卷或章」） */
export const CHAPTER_NAV_NODE_TYPES = ['volume', 'chapter'] as const;
export const chapterNavNodeTypeSchema = z.enum(CHAPTER_NAV_NODE_TYPES);
export type ChapterNavNodeType = z.infer<typeof chapterNavNodeTypeSchema>;

/** 每行最多 2 个徽标，其余进溢出菜单（设计 §2.1 / 技术方案 §三） */
export const NAV_BADGE_MAX = 2;

/**
 * 徽标类型与优先级（设计 §2.1）：修订 > 待办/评论 > 字数 > 阶段。
 * 数组顺序即优先级顺序，同优先级按数量降序；由 T02 前端按此顺序挑选 NAV_BADGE_MAX 个。
 */
export const CHAPTER_NAV_BADGE_KINDS = ['revisions', 'todos', 'comments', 'word_target', 'stage'] as const;
export const chapterNavBadgeKindSchema = z.enum(CHAPTER_NAV_BADGE_KINDS);
export type ChapterNavBadgeKind = z.infer<typeof chapterNavBadgeKindSchema>;

// ───────────────────────────── 导航树 ─────────────────────────────

/**
 * 未处理计数（设计 §2.2 `pending`）。
 * 口径与技术方案 §2.2 一致：修订为待处理态、待办为未完成态、评论为未解决态；
 * 三者均按 chapter_id 分组聚合，卷节点为卷内章求和。
 */
export const chapterNavPendingSchema = z
  .object({
    revisions: z.number().int().nonnegative(),
    todos: z.number().int().nonnegative(),
    comments: z.number().int().nonnegative()
  })
  .strict();
export type ChapterNavPending = z.infer<typeof chapterNavPendingSchema>;

/** 卷/章节点公共字段（设计 §2.2 表格逐项对应） */
const navigationNodeFields = {
  id,
  title: z.string().min(1).max(200),
  /** 正文非空白字数；卷节点为卷内章之和（与 /tree 的 word_count 同一纯函数） */
  wordCount: z.number().int().nonnegative(),
  /** 目标字数；0 表示未设目标，前端不渲染进度点 */
  wordTarget: z.number().int().nonnegative(),
  pending: chapterNavPendingSchema
};

export const chapterNavChapterNodeSchema = z
  .object({
    ...navigationNodeFields,
    type: z.literal('chapter'),
    stage: chapterNavStageSchema,
    /** 最后编辑时间；chapters.updated_at 非空，章节点必有值 */
    lastEditedAt: timestamp
  })
  .strict();
export type ChapterNavChapterNode = z.infer<typeof chapterNavChapterNodeSchema>;

export const chapterNavVolumeNodeSchema = z
  .object({
    ...navigationNodeFields,
    type: z.literal('volume'),
    /** 卷无阶段，固定 null（阶段是章节级概念） */
    stage: z.null(),
    /** 最后编辑时间；卷节点取卷内章最大值，卷内无章时为 null */
    lastEditedAt: timestamp.nullable(),
    chapters: z.array(chapterNavChapterNodeSchema)
  })
  .strict();
export type ChapterNavVolumeNode = z.infer<typeof chapterNavVolumeNodeSchema>;

/**
 * GET /works/:workId/navigation 响应（开关 CHAPTER_NAV_AGGREGATE，默认关）。
 * 卷按 position 升序，章按 volume 内 position 升序；只读聚合，不返回正文。
 */
export const chapterNavigationResponseSchema = z
  .object({
    work_id: id,
    volumes: z.array(chapterNavVolumeNodeSchema)
  })
  .strict();
export type ChapterNavigationResponse = z.infer<typeof chapterNavigationResponseSchema>;

// ───────────────────────────── 批量结构操作（T05） ─────────────────────────────

/** 单次批量最多 200 章（02 §三） */
export const NAV_BATCH_MAX_IDS = 200;

/** 四类批量动作（设计 §五 / 02 §三）：移到卷、批量重命名、拆卷、合并章节 */
export const CHAPTER_NAV_BATCH_ACTIONS = [
  'move_to_volume',
  'rename_sequential',
  'split_volume',
  'merge_chapters'
] as const;
export const chapterNavBatchActionSchema = z.enum(CHAPTER_NAV_BATCH_ACTIONS);
export type ChapterNavBatchAction = z.infer<typeof chapterNavBatchActionSchema>;

const batchIdsSchema = z
  .array(id)
  .min(1)
  .max(NAV_BATCH_MAX_IDS)
  .refine((ids) => new Set(ids).size === ids.length, { message: '章节 id 不可重复' });

/** 移到卷：目标卷必须属于同一作品 */
export const chapterNavBatchMovePayloadSchema = z.object({ volume_id: id }).strict();
/** 批量重命名：按选中顺序连续编号「第 N 章」，start 默认 1；预览在前端，服务端只落最终标题 */
export const chapterNavBatchRenamePayloadSchema = z
  .object({ start: z.number().int().min(1).max(99_999).optional() })
  .strict();
/** 拆卷：新卷标题可选，缺省「新卷 N」 */
export const chapterNavBatchSplitPayloadSchema = z
  .object({ title: z.string().trim().min(1).max(120).optional() })
  .strict();
/** 合并章节：无额外参数，按 position 顺序拼接并保留首章 */
export const chapterNavBatchMergePayloadSchema = z.object({}).strict();

/**
 * PATCH /works/:workId/chapters/batch 请求（开关 CHAPTER_NAV_BATCH，默认关）。
 * ids 必须同作品且非空（跨作品/不存在由服务端整体拒绝）；四类动作均可选带 payload。
 */
export const chapterNavBatchRequestSchema = z.discriminatedUnion('action', [
  z.object({
    action: z.literal('move_to_volume'),
    ids: batchIdsSchema,
    payload: chapterNavBatchMovePayloadSchema
  }).strict(),
  z.object({
    action: z.literal('rename_sequential'),
    ids: batchIdsSchema,
    payload: chapterNavBatchRenamePayloadSchema.optional()
  }).strict(),
  z.object({
    action: z.literal('split_volume'),
    ids: batchIdsSchema,
    payload: chapterNavBatchSplitPayloadSchema.optional()
  }).strict(),
  z.object({
    action: z.literal('merge_chapters'),
    ids: batchIdsSchema,
    payload: chapterNavBatchMergePayloadSchema.optional()
  }).strict()
]);
export type ChapterNavBatchRequest = z.infer<typeof chapterNavBatchRequestSchema>;

/** 单条失败原因（全成或全败时随 4xx 响应的 details.failed 返回，供重试） */
export const chapterNavBatchFailureSchema = z
  .object({
    id: id.nullable(),
    reason: z.string().min(1).max(200)
  })
  .strict();
export type ChapterNavBatchFailure = z.infer<typeof chapterNavBatchFailureSchema>;

/** 结构操作附加结果：拆卷的新卷、合并保留章与标失效锚点数 */
export const chapterNavBatchResultSchema = z
  .object({
    volume_id: id.nullable().optional(),
    chapter_id: id.nullable().optional(),
    invalidated_anchors: z.number().int().nonnegative().optional()
  })
  .strict();
export type ChapterNavBatchResult = z.infer<typeof chapterNavBatchResultSchema>;

/**
 * 批量操作响应（02 §三 `{ updated, failed }`）。
 * 单请求事务、全成或全败：成功时 failed 恒为空数组，失败整体回滚并以 4xx 返回原因。
 */
export const chapterNavBatchResponseSchema = z
  .object({
    updated: z.array(id),
    failed: z.array(chapterNavBatchFailureSchema),
    result: chapterNavBatchResultSchema.nullable()
  })
  .strict();
export type ChapterNavBatchResponse = z.infer<typeof chapterNavBatchResponseSchema>;

// ───────────────────────────── 正文检索（T04） ─────────────────────────────

/** 单次检索每组最多返回 50 条（02 §三 / 01 D04） */
export const NAV_SEARCH_LIMIT = 50;
/** 结果分组默认每组 10 条，前端可展开已返回的其他命中（01 §2.3） */
export const NAV_SEARCH_GROUP_DEFAULT = 10;
/** 关键词长度上限 100 字（02 §三） */
export const NAV_SEARCH_QUERY_MAX = 100;

/**
 * GET /works/:workId/search 查询参数（开关 CHAPTER_NAV_SEARCH，默认关）。
 * limit 为「每组」返回上限：缺省 NAV_SEARCH_GROUP_DEFAULT，最大 NAV_SEARCH_LIMIT。
 */
export const chapterNavSearchQuerySchema = z
  .object({
    q: z.string().trim().min(1).max(NAV_SEARCH_QUERY_MAX),
    limit: z.coerce.number().int().min(1).max(NAV_SEARCH_LIMIT).optional()
  })
  .strict();
export type ChapterNavSearchQuery = z.infer<typeof chapterNavSearchQuerySchema>;

/**
 * 命中项（设计 §四 / 02 §三）：id 为章节 id；offset 为正文纯文本偏移（0 基），
 * snippet 为命中位置前后截取的上下文；标题命中项 offset 固定 0。
 */
export const chapterNavSearchHitSchema = z
  .object({
    id,
    title: z.string().min(1).max(200),
    snippet: z.string(),
    offset: z.number().int().nonnegative()
  })
  .strict();
export type ChapterNavSearchHit = z.infer<typeof chapterNavSearchHitSchema>;

/**
 * 检索响应：按「章节标题 / 正文命中」分两组返回，无结果时两组均为空数组（不报错）。
 * 不触发索引重建，只做查询（01 §2.8）。
 */
export const chapterNavSearchResponseSchema = z
  .object({
    query: z.string().min(1),
    titles: z.array(chapterNavSearchHitSchema),
    body: z.array(chapterNavSearchHitSchema)
  })
  .strict();
export type ChapterNavSearchResponse = z.infer<typeof chapterNavSearchResponseSchema>;

// ───────────────────────────── 字数目标（T06） ─────────────────────────────

/**
 * 目标字数上限（防误填；0 表示未设目标，前端不渲染进度点）。
 * 字数本身只读、由服务端 countDocumentCharacters 计算；目标字段作者可写（01 §四）。
 */
export const NAV_WORD_TARGET_MAX = 1_000_000;

/**
 * 章 / 卷目标字数写入请求（开关复用 CHAPTER_NAV_AGGREGATE，默认关）。
 * 目标为 0 表示清空目标；导航接口不自动改写目标（01 §2.5）。
 */
export const chapterNavWordTargetRequestSchema = z
  .object({
    word_target: z.number().int().min(0).max(NAV_WORD_TARGET_MAX)
  })
  .strict();
export type ChapterNavWordTargetRequest = z.infer<typeof chapterNavWordTargetRequestSchema>;

/** 目标写入响应：返回被更新的章或卷 id 与新的目标值（字数仍以导航接口为准） */
export const chapterNavWordTargetResponseSchema = z
  .object({
    id,
    word_target: z.number().int().min(0).max(NAV_WORD_TARGET_MAX)
  })
  .strict();
export type ChapterNavWordTargetResponse = z.infer<typeof chapterNavWordTargetResponseSchema>;

// ───────────────────────────── 章节阶段（T02） ─────────────────────────────

/**
 * 章阶段写入请求（开关复用 CHAPTER_NAV_AGGREGATE，默认关）。
 * 阶段是编辑进度四态，与「发布态」分列：`published` 只表示作者标记到发布阶段，
 * 不等于作品已上线；本仓库无独立发布态字段，导航只按 `stage` 列渲染（02 §2.2）。
 * 本期只开放单章写入，批量改阶段不在本期（01 §四）。
 */
export const chapterNavStageRequestSchema = z
  .object({
    stage: chapterNavStageSchema
  })
  .strict();
export type ChapterNavStageRequest = z.infer<typeof chapterNavStageRequestSchema>;

/** 阶段写入响应：返回被更新的章 id 与新的阶段（导航状态簇仍以聚合接口为准） */
export const chapterNavStageResponseSchema = z
  .object({
    id,
    stage: chapterNavStageSchema
  })
  .strict();
export type ChapterNavStageResponse = z.infer<typeof chapterNavStageResponseSchema>;
