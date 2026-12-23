import { z } from 'zod';
import { subgraphTaskTypeSchema } from './subgraph';

// M-Rec-1 T01 工作台智能推荐契约（详细设计 §二–§七；技术方案 §二–§七；任务规划 T01）
// 覆盖：上下文、候选条目与理由展开、推荐响应、行为事件、八态面板、GenerationExtras。
// 只定义形状、上限与权重常量；召回/打分/排序在 apps/api/src/knowledge/recommendation/，
// 面板状态机与双向同步在 apps/web/src/workbench/recommendation/（T05/T06）。

const id = z.string().uuid();
const tagSlug = z.string().trim().min(1).max(40);

// ───────────────────────────── 规模与权重常量 ─────────────────────────────

/** 候选池软上限（技术方案 §2.2；hard 条目不受限，不被挤出） */
export const RECOMMEND_POOL_SOFT_CAP = 80;
/** 软池中 work 池优先比例（决策 1） */
export const RECOMMEND_WORK_POOL_RATIO = 0.7;
/** 单次返回最多 8 条（决策 2） */
export const RECOMMEND_RETURN_MAX = 8;
/** 面板默认展示 5 条，展开看 8 条（决策 2） */
export const RECOMMEND_DISPLAY_DEFAULT = 5;
/** 同一 type 最多 3 条（技术方案 §三 排序） */
export const RECOMMEND_SAME_TYPE_MAX = 3;
/** 多样性窗口：前 5 条至少 2 种 type */
export const RECOMMEND_TOP_WINDOW = 5;
export const RECOMMEND_TOP_MIN_TYPES = 2;
/** 低于该分数不展示（走冷启动） */
export const RECOMMEND_MIN_SCORE = 0.15;

/** 一跳召回上限：每角色 ≤10、总计 ≤30（决策 3） */
export const RECOMMEND_ONE_HOP_PER_NODE = 10;
export const RECOMMEND_ONE_HOP_TOTAL = 30;
/** 文本窗口：光标前后各 200 字（技术方案 §2.1） */
export const RECOMMEND_TEXT_WINDOW_CHARS = 200;
/** 候选缓存 TTL（技术方案 §四） */
export const RECOMMEND_CACHE_TTL_SECONDS = 60;
/** 行为降权窗口：近 24h cite/add_gen（技术方案 §三） */
export const RECOMMEND_PENALTY_WINDOW_HOURS = 24;
/** dismiss 屏蔽窗口：7 天（技术方案 §三） */
export const RECOMMEND_DISMISS_WINDOW_DAYS = 7;
/** 行为降权乘子区间：cite/add_gen 后 ×0.25–0.4（技术方案 §三） */
export const RECOMMEND_PENALTY_MIN = 0.25;
export const RECOMMEND_PENALTY_MAX = 0.4;
/** 客户端 recentRefIds 乘子 ×0.3 */
export const RECOMMEND_RECENT_REF_MULTIPLIER = 0.3;
/** 注入上限 3 条（需求澄清 §六 预算膨胀） */
export const RECOMMEND_EXTRAS_MAX = 3;

/** graph 分量：scene 角色本身 1.0，一跳邻居 0.75–0.9（详细设计 §2.4） */
export const RECOMMEND_GRAPH_SCENE_SELF = 1;
export const RECOMMEND_GRAPH_NEIGHBOR_MIN = 0.75;
export const RECOMMEND_GRAPH_NEIGHBOR_MAX = 0.9;

/**
 * 六项权重（技术方案 §三）：tag .30 / text .25 / character .20 / usage .10 / typeFit .10 / freshness .05。
 * graph 不单列权重，按 `max(character, graph)` 并入 character 通道（详细设计 §2.4）。
 */
export const RECOMMEND_WEIGHTS = Object.freeze({
  tag: 0.3,
  text: 0.25,
  character: 0.2,
  usage: 0.1,
  typeFit: 0.1,
  freshness: 0.05
});
export type RecommendWeights = typeof RECOMMEND_WEIGHTS;

// ───────────────────────────── 枚举 ─────────────────────────────

/**
 * 推荐面板来源 surface（技术方案 §2.1）。
 * 只允许在末尾追加：既有值不可删除或改名，旧值语义保持不变。
 * D-5=A：`drawer` 为知识库抽屉内嵌推荐条（T3.2）。
 */
export const RECOMMEND_SURFACES = ['editor', 'plot', 'role_map', 'roleplay', 'drawer'] as const;
export const recommendSurfaceSchema = z.enum(RECOMMEND_SURFACES);
export type RecommendSurface = z.infer<typeof recommendSurfaceSchema>;

/** 候选种类：知识条目 / 角色档案 */
export const RECOMMEND_ITEM_KINDS = ['entry', 'character'] as const;
export const recommendItemKindSchema = z.enum(RECOMMEND_ITEM_KINDS);
export type RecommendItemKind = z.infer<typeof recommendItemKindSchema>;

/** 卡片动作：引用 / 加入生成 / 查看（详细设计 §4.2） */
export const RECOMMEND_ITEM_ACTIONS = ['cite', 'add_to_generation', 'open'] as const;
export const recommendActionSchema = z.enum(RECOMMEND_ITEM_ACTIONS);
export type RecommendAction = z.infer<typeof recommendActionSchema>;

/** 理由次要信号（详细设计 §4.1；cold 为冷启动兜底文案） */
export const RECOMMEND_SIGNAL_KEYS = ['tag', 'text', 'character', 'graph', 'usage', 'type', 'freshness', 'cold'] as const;
export const recommendSignalKeySchema = z.enum(RECOMMEND_SIGNAL_KEYS);
export type RecommendSignalKey = z.infer<typeof recommendSignalKeySchema>;

/** 降级原因：一跳失败 / 行为库不可用（D02、D10 fail-open 口径） */
export const RECOMMEND_DEGRADE_REASONS = ['one_hop_failed', 'feedback_unavailable'] as const;
export const recommendDegradeReasonSchema = z.enum(RECOMMEND_DEGRADE_REASONS);
export type RecommendDegradeReason = z.infer<typeof recommendDegradeReasonSchema>;

/** 空面板原因：冷启动 / 有上下文但无命中（D08 empty_cold / empty_hint） */
export const RECOMMEND_EMPTY_REASONS = ['cold_start', 'no_hint'] as const;
export const recommendEmptyReasonSchema = z.enum(RECOMMEND_EMPTY_REASONS);
export type RecommendEmptyReason = z.infer<typeof recommendEmptyReasonSchema>;

/** 行为事件类型：曝光 / 引用 / 加入生成 / 查看 / 忽略（详细设计 §3.1） */
export const RECOMMEND_EVENT_TYPES = ['impress', 'cite', 'add_gen', 'open', 'dismiss'] as const;
export const recommendEventTypeSchema = z.enum(RECOMMEND_EVENT_TYPES);
export type RecommendEventType = z.infer<typeof recommendEventTypeSchema>;

/** 单批事件上限：批量上报、可丢（详细设计 §3.5） */
export const RECOMMEND_EVENTS_MAX = 50;

// ───────────────────────────── 负反馈（W20 T03 / 右侧面板强化设计 §三） ─────────────────────────────

/** 三档负反馈原因：不感兴趣 / 不相关 / 已掌握 */
export const RECOMMEND_FEEDBACK_REASONS = ['not_interested', 'irrelevant', 'already_known'] as const;
export const recommendFeedbackReasonSchema = z.enum(RECOMMEND_FEEDBACK_REASONS);
export type RecommendFeedbackReason = z.infer<typeof recommendFeedbackReasonSchema>;

/**
 * 三档降权系数（乘子）。
 * 注意：**数值越小降得越狠**——`not_interested` 0.3 最强（只剩三成），
 * `irrelevant` 0.5 次之，`already_known` 0.8 最弱（已掌握只做轻微降权）。
 * 只降权不屏蔽、不删条目；生效系数在打分时乘进最终 score（0–1 后 clamp）。
 */
export const RECOMMEND_FEEDBACK_WEIGHTS: Readonly<Record<RecommendFeedbackReason, number>> = Object.freeze({
  not_interested: 0.3,
  irrelevant: 0.5,
  already_known: 0.8
});

/** 同一 entry_type 连续负反馈达到该条数即进入冷却（第 3 次当日起算） */
export const RECOMMEND_FEEDBACK_COOLDOWN_THRESHOLD = 3;
/** 冷却天数：按 UTC 自然日 00:00 起算 7 天 */
export const RECOMMEND_FEEDBACK_COOLDOWN_DAYS = 7;
/** 降权统计窗口：最近 90 天反馈 */
export const RECOMMEND_FEEDBACK_WINDOW_DAYS = 90;

/** 提交负反馈请求体：只接受 reason，拒绝未知字段 */
export const recommendFeedbackRequestSchema = z
  .object({
    reason: recommendFeedbackReasonSchema
  })
  .strict();
export type RecommendFeedbackRequest = z.infer<typeof recommendFeedbackRequestSchema>;

/**
 * 提交/撤销负反馈后的生效状态：
 * weight 为该 entry 当前生效系数（1 表示无降权），
 * cooldown_until 为该 entry_type 的冷却截止时间（未冷却为 null）。
 * 写入失败走 fail-open：degraded=true、weight=1，不阻断推荐主路径。
 */
export const recommendFeedbackResponseSchema = z
  .object({
    entry_id: id,
    entry_type: z.string().trim().min(1).max(32),
    reason: recommendFeedbackReasonSchema,
    weight: z.number().min(0).max(1),
    cooldown_until: z.string().datetime().nullable(),
    degraded: z.boolean()
  })
  .strict();
export type RecommendFeedbackResponse = z.infer<typeof recommendFeedbackResponseSchema>;

/** 单条反馈状态（列表/排查用） */
export const recommendFeedbackStateSchema = z
  .object({
    entry_id: id,
    entry_type: z.string().trim().min(1).max(32),
    reason: recommendFeedbackReasonSchema,
    weight: z.number().min(0).max(1),
    created_at: z.string().datetime()
  })
  .strict();
export type RecommendFeedbackState = z.infer<typeof recommendFeedbackStateSchema>;

/** 面板八态（技术方案 §六；D08） */
export const RECOMMEND_PANEL_STATES = [
  'collapsed',
  'opening',
  'loading',
  'ready',
  'stale',
  'error',
  'empty_cold',
  'empty_hint'
] as const;
export const recommendPanelStateSchema = z.enum(RECOMMEND_PANEL_STATES);
export type RecommendPanelState = z.infer<typeof recommendPanelStateSchema>;

// ───────────────────────────── 上下文 ─────────────────────────────

/**
 * 推荐上下文（POST /works/:workId/recommend 请求体）。
 * workId 走路径，不重复放在 body；所有数组字段有默认值，调用方可省略。
 */
export const recommendContextSchema = z
  .object({
    chapter_id: id.optional(),
    /** 光标前后各 200 字，合计上限 400 */
    text_window: z.string().max(RECOMMEND_TEXT_WINDOW_CHARS * 2).default(''),
    scene_character_ids: z.array(id).max(20).default([]),
    scene_character_names: z.array(z.string().trim().min(1).max(60)).max(20).default([]),
    work_tags: z.array(tagSlug).max(20).default([]),
    chapter_tags: z.array(tagSlug).max(20).default([]),
    recent_ref_ids: z.array(id).max(50).default([]),
    /** 「换一批」排除项；连续 3 次清空由前端负责（技术方案 §四） */
    exclude_ids: z.array(id).max(RECOMMEND_POOL_SOFT_CAP).default([]),
    surface: recommendSurfaceSchema.default('editor'),
    task_type: subgraphTaskTypeSchema.optional(),
    /** 需要返回的条数：默认 8（面板默认只展示前 5 条） */
    limit: z.number().int().min(RECOMMEND_DISPLAY_DEFAULT).max(RECOMMEND_RETURN_MAX).default(RECOMMEND_RETURN_MAX),
    /** 竞态标识：响应原样回传，前端丢弃非最新 reqId 的结果 */
    req_id: z.string().trim().min(1).max(64).optional()
  })
  .strict();
export type RecommendContext = z.infer<typeof recommendContextSchema>;
/** 调用侧入参：带默认值的字段可省略 */
export type RecommendContextInput = z.input<typeof recommendContextSchema>;

// ───────────────────────────── 候选与理由 ─────────────────────────────

/** 次要信号：label 为短文案，weight 仅调试期透出 */
export const recommendReasonSignalSchema = z
  .object({
    key: recommendSignalKeySchema,
    label: z.string().trim().min(1).max(40),
    weight: z.number().min(0).max(1).optional()
  })
  .strict();
export type RecommendReasonSignal = z.infer<typeof recommendReasonSignalSchema>;

/** 理由：主理由一句话 + 最多 3 条次要信号（详细设计 §4.3） */
export const recommendReasonDetailSchema = z
  .object({
    primary: z.string().trim().min(1).max(120),
    signals: z.array(recommendReasonSignalSchema).max(3)
  })
  .strict();
export type RecommendReasonDetail = z.infer<typeof recommendReasonDetailSchema>;

/**
 * 候选条目：只读展示字段。
 * in_generation 由服务端按会话 extras 计算；服务端不知会话态时为 false，前端以 extras 覆盖。
 */
export const recommendItemSchema = z
  .object({
    id,
    kind: recommendItemKindSchema,
    type: z.string().trim().min(1).max(32),
    title: z.string().trim().min(1).max(200),
    preview: z.string().max(200),
    score: z.number().min(0).max(1),
    /** 兼容字段：旧客户端只读该字符串 */
    reason: z.string().trim().min(1).max(120),
    reason_detail: recommendReasonDetailSchema,
    actions: z.array(recommendActionSchema).max(RECOMMEND_ITEM_ACTIONS.length),
    in_generation: z.boolean().default(false),
    /** 因负反馈降权（卡片标注「因此前忽略已降权」）；默认 false 兼容旧调用方 */
    downranked: z.boolean().default(false)
  })
  .strict();
export type RecommendItem = z.infer<typeof recommendItemSchema>;

/** 推荐响应：items 最多 8 条；空列表时给出 empty_reason */
export const recommendResponseSchema = z
  .object({
    req_id: z.string().max(64).nullable(),
    items: z.array(recommendItemSchema).max(RECOMMEND_RETURN_MAX),
    pool_size: z.number().int().nonnegative(),
    degraded: z.boolean(),
    reasons: z.array(recommendDegradeReasonSchema).max(3),
    empty_reason: recommendEmptyReasonSchema.nullable()
  })
  .strict();
export type RecommendResponse = z.infer<typeof recommendResponseSchema>;

// ───────────────────────────── 行为事件 ─────────────────────────────

/**
 * 单条行为事件（详细设计 §3.5）。
 * ts 为客户端毫秒时间戳，仅用于排序参考；落库时间以服务端为准。
 */
export const recommendEventSchema = z
  .object({
    type: recommendEventTypeSchema,
    entry_id: id,
    chapter_id: id.optional(),
    /** 曝光位次（impress 用），0 基 */
    position: z.number().int().nonnegative().max(RECOMMEND_POOL_SOFT_CAP).optional(),
    ts: z.number().int().nonnegative().optional()
  })
  .strict();
export type RecommendEvent = z.infer<typeof recommendEventSchema>;

export const recommendEventsRequestSchema = z
  .object({
    events: z.array(recommendEventSchema).min(1).max(RECOMMEND_EVENTS_MAX)
  })
  .strict();
export type RecommendEventsRequest = z.infer<typeof recommendEventsRequestSchema>;

/**
 * 事件上报响应：事件可丢（D10）。
 * 存储不可用时返回 degraded=true、recorded=0，HTTP 仍 200，不阻断引用主路径。
 */
export const recommendEventsResponseSchema = z
  .object({
    recorded: z.number().int().nonnegative(),
    rejected: z.number().int().nonnegative(),
    degraded: z.boolean()
  })
  .strict();
export type RecommendEventsResponse = z.infer<typeof recommendEventsResponseSchema>;

// ───────────────────────────── GenerationExtras ─────────────────────────────

/**
 * 会话态「将带入生成」（详细设计 §五；技术方案 §七）。
 * 唯一事实来源：面板「加入生成」与生成前确认条都是它的视图；刷新可丢。
 * labels 为 entryId/characterId → 展示文案，供确认条 chip 使用。
 */
export const generationExtrasSchema = z
  .object({
    extra_focus_ids: z.array(id).max(RECOMMEND_EXTRAS_MAX).default([]),
    extra_entry_ids: z.array(id).max(RECOMMEND_EXTRAS_MAX).default([]),
    extra_context_tags: z.array(tagSlug).max(20).default([]),
    labels: z.record(z.string().max(200)).default({})
  })
  .strict();
export type GenerationExtras = z.infer<typeof generationExtrasSchema>;
export type GenerationExtrasInput = z.input<typeof generationExtrasSchema>;

/** 空 extras（无加入生成时确认条整条隐藏） */
export function emptyGenerationExtras(): GenerationExtras {
  return { extra_focus_ids: [], extra_entry_ids: [], extra_context_tags: [], labels: {} };
}

/** 是否已有「将带入生成」内容（确认条显隐判定） */
export function hasGenerationExtras(extras: GenerationExtras): boolean {
  return extras.extra_focus_ids.length > 0 || extras.extra_entry_ids.length > 0;
}
