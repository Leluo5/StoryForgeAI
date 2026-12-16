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
