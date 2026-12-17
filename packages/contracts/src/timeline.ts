import { z } from 'zod';

// W25a F2 §2.9 时间线视图：只读的「故事时间线」，不新建时间线主数据。
// 口径（产品已确认）：
//   - 排序轴是 chapters.position（卷 position 优先的章序口径，与体检一致）；
//   - 区间同时支持章节 id 与 position，有 id 且能解析时优先用 id；
//   - 无章节归属的节点进 undated，不伪造章节；undated 最多 200 条。

const id = z.string().uuid();

export const TIMELINE_KINDS = ['chapter', 'node', 'relation', 'foreshadow'] as const;
export const TIMELINE_UNDATED_LIMIT = 200;

export const timelineKindSchema = z.enum(TIMELINE_KINDS);
export type TimelineKind = z.infer<typeof timelineKindSchema>;

const positionParam = z.coerce.number().int().nonnegative();

export const timelineQuerySchema = z.object({
  /** 区间起点：章节 id（优先） */
  fromChapter: id.optional(),
  /** 区间终点：章节 id（优先） */
  toChapter: id.optional(),
  /** 区间起点：章序（id 无法解析时回退） */
  fromPosition: positionParam.optional(),
  /** 区间终点：章序（id 无法解析时回退） */
  toPosition: positionParam.optional(),
  /** 逗号分隔的类型过滤，缺省四类全返回 */
  kinds: z.string().trim().max(64).optional(),
  /** 只看与某角色相关的条目（关系/节点归属） */
  characterId: id.optional()
});
export type TimelineQuery = z.infer<typeof timelineQuerySchema>;

export const timelineChapterSchema = z.object({
  id,
  /** 卷 position 优先的章序（0 起连续） */
  position: z.number().int().nonnegative(),
  title: z.string().max(200)
});
export type TimelineChapter = z.infer<typeof timelineChapterSchema>;

export const timelineJumpSchema = z.object({
  tab: z.enum(['write', 'plot']),
  chapter_id: id.nullable(),
  node_id: id.nullable(),
  paragraph_pid: z.string().max(36).nullable()
});
export type TimelineJump = z.infer<typeof timelineJumpSchema>;

export const timelineItemSchema = z.object({
  kind: timelineKindSchema,
  id,
  chapter_id: id.nullable(),
  position: z.number().int().nonnegative().nullable(),
  /** 同章内排序键：节点 sibling_order、事件时间戳；章条目固定 -1 */
  sort_key: z.number().int(),
  title: z.string().max(200),
  summary: z.string().max(300),
  /** 相关角色名（关系两端 / 节点归属），无则空数组 */
  actors: z.array(z.string().max(120)),
  /** 自由文本时间点，只展示不解析（设计 §3.2） */
  time_point: z.string().max(120).nullable(),
  jump: timelineJumpSchema
});
export type TimelineItem = z.infer<typeof timelineItemSchema>;

export const timelineResponseSchema = z.object({
  chapters: z.array(timelineChapterSchema),
  items: z.array(timelineItemSchema),
  undated: z.array(timelineItemSchema),
  /** undated 总数（超过 TIMELINE_UNDATED_LIMIT 时提示收窄范围） */
  undated_total: z.number().int().nonnegative(),
  /** 实际生效区间（章序）；null 表示该侧不限 */
  range: z.object({
    from: z.number().int().nonnegative().nullable(),
    to: z.number().int().nonnegative().nullable()
  })
});
export type TimelineResponse = z.infer<typeof timelineResponseSchema>;
