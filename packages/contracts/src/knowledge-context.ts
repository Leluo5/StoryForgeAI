import { z } from 'zod';

// ============================================================================
// 知识上下文（ContextPort）契约 —— 接口契约 §5.7.1（v1.3 冻结）
//
// 边界（步 1「最小闭环」）：
// - 只定义 §5.7.1 已冻结的请求/响应形状、默认值与上限；不含库务 Job（§5.7.2 起属步 2/3）。
// - 纯只读：不写 L0、不改条目；子图/召回软失败不升 5xx（对应块置空 + meta.partial_errors）。
// - HTTP 对前端可选（预览/评测）；写作主路径由服务端编排进程内调用同一服务。
// ============================================================================

const id = z.string().uuid();
const tag = z.string().trim().min(1).max(40);

/** scope：有 work_id 时默认 work_then_global，否则 global（§5.7.1） */
export const KNOWLEDGE_CONTEXT_SCOPES = ['work', 'global', 'work_then_global'] as const;
export const knowledgeContextScopeSchema = z.enum(KNOWLEDGE_CONTEXT_SCOPES);
export type KnowledgeContextScope = z.infer<typeof knowledgeContextScopeSchema>;

/** 参考素材来源（§5.7.1 reference_blocks.source） */
export const KNOWLEDGE_CONTEXT_REFERENCE_SOURCES = ['extra', 'retrieve', 'pin'] as const;
export const knowledgeContextReferenceSourceSchema = z.enum(KNOWLEDGE_CONTEXT_REFERENCE_SOURCES);
export type KnowledgeContextReferenceSource = z.infer<typeof knowledgeContextReferenceSourceSchema>;

/**
 * 软失败原因码（§5.7.1 meta.partial_errors）。
 * - subgraph_timeout / retrieve_timeout：超过整体 150ms 软预算，返回已凑齐部分；
 * - subgraph_error / retrieve_error：子图或召回抛错，对应块置空；
 * - invalid_focus：焦点 id 非法（非 UUID 或超过 8 个），子图跳过。
 */
export const KNOWLEDGE_CONTEXT_PARTIAL_ERROR_CODES = [
  'subgraph_timeout',
  'subgraph_error',
  'retrieve_timeout',
  'retrieve_error',
  'invalid_focus'
] as const;
export const knowledgeContextPartialErrorSchema = z.enum(KNOWLEDGE_CONTEXT_PARTIAL_ERROR_CODES);
export type KnowledgeContextPartialError = z.infer<typeof knowledgeContextPartialErrorSchema>;

/** 默认预算（§5.7.1「默认由服务端与子图预算协调（如 800）」） */
export const KNOWLEDGE_CONTEXT_DEFAULT_MAX_CHARS = 800;
/** 非角色参考条默认上限（§5.7.1） */
export const KNOWLEDGE_CONTEXT_DEFAULT_MAX_ENTRIES = 6;
/** 整体软超时目标：≤150ms，超时返回已凑齐部分且不阻断写作（§5.7.1） */
export const KNOWLEDGE_CONTEXT_TIMEOUT_MS = 150;

const KNOWLEDGE_CONTEXT_MAX_ENTRIES_LIMIT = 8;
const KNOWLEDGE_CONTEXT_MAX_CHARS_LIMIT = 4000;
const KNOWLEDGE_CONTEXT_SNIPPET_MAX = 400;
const KNOWLEDGE_CONTEXT_SETTING_CARDS_MAX = 5;
const KNOWLEDGE_CONTEXT_SETTING_CARD_BULLETS_MAX = 3;
const KNOWLEDGE_CONTEXT_SETTING_CARD_BULLET_MAX = 80;

// ───────────────────────────── 请求 ─────────────────────────────

/**
 * TagFilterSpec 对齐（§5.7.1）：tags / mode / protect_hard_neighbors。
 * mode 缺省由调用方决定（有 tags 则 boost_only）；此处只校验取值。
 */
export const knowledgeContextTagFilterSchema = z
  .object({
    tags: z.array(tag).max(20).default([]),
    mode: z.enum(['any', 'all', 'boost_only']).optional(),
    protect_hard_neighbors: z.boolean().default(true)
  })
  .strict();
export type KnowledgeContextTagFilter = z.infer<typeof knowledgeContextTagFilterSchema>;

/**
 * 组装请求（§5.7.1 请求体）。
 * `.strict()`：未知字段拒绝（契约冻结，防止客户端夹带未定义字段）。
 */
export const knowledgeContextRequestSchema = z
  .object({
    work_id: id.optional(),
    scope: knowledgeContextScopeSchema.optional(),
    // 任务类型为开放字符串（scene_write | roleplay | plot_derive | duet | kb_qa | …）
    task_type: z.string().trim().min(1).max(40),
    scene_ids: z.array(id).max(20).default([]),
    focus_ids: z.array(id).max(8).default([]),
    extra_focus_ids: z.array(id).max(8).default([]),
    extra_entry_ids: z.array(id).max(20).default([]),
    extra_context_tags: z.array(tag).max(20).default([]),
    query_text: z.string().trim().max(2000).optional(),
    max_chars: z.number().int().min(50).max(KNOWLEDGE_CONTEXT_MAX_CHARS_LIMIT).optional(),
    max_entries: z.number().int().min(1).max(KNOWLEDGE_CONTEXT_MAX_ENTRIES_LIMIT).optional(),
    include_subgraph: z.boolean().default(true),
    tag_filter: knowledgeContextTagFilterSchema.optional()
  })
  .strict();
export type KnowledgeContextRequest = z.infer<typeof knowledgeContextRequestSchema>;
export type KnowledgeContextRequestInput = z.input<typeof knowledgeContextRequestSchema>;

// ───────────────────────────── 响应 ─────────────────────────────

export const knowledgeContextReferenceBlockSchema = z
  .object({
    entry_id: id,
    title: z.string().max(200),
    // 条目类型码（KNOWLEDGE_ENTRY_TYPES 之一或历史值，按 32 字符截断）
    type: z.string().max(32),
    snippet: z.string().max(KNOWLEDGE_CONTEXT_SNIPPET_MAX),
    source: knowledgeContextReferenceSourceSchema
  })
  .strict();
export type KnowledgeContextReferenceBlock = z.infer<typeof knowledgeContextReferenceBlockSchema>;

export const knowledgeContextSettingCardSchema = z
  .object({
    entry_id: id,
    title: z.string().max(200),
    bullets: z.array(z.string().min(1).max(KNOWLEDGE_CONTEXT_SETTING_CARD_BULLET_MAX)).max(
      KNOWLEDGE_CONTEXT_SETTING_CARD_BULLETS_MAX
    )
  })
  .strict();
export type KnowledgeContextSettingCard = z.infer<typeof knowledgeContextSettingCardSchema>;

export const knowledgeContextMetaSchema = z
  .object({
    graph_version: z.string().max(40).optional(),
    entry_ids: z.array(id).max(20),
    node_ids: z.array(id).max(8).optional(),
    truncated: z.boolean(),
    chars: z.number().int().nonnegative(),
    scope_used: knowledgeContextScopeSchema,
    partial_errors: z.array(knowledgeContextPartialErrorSchema).max(5).optional()
  })
  .strict();
export type KnowledgeContextMeta = z.infer<typeof knowledgeContextMetaSchema>;

export const knowledgeContextResultSchema = z
  .object({
    subgraph_block: z.string().nullable(),
    reference_blocks: z.array(knowledgeContextReferenceBlockSchema).max(10),
    setting_cards: z.array(knowledgeContextSettingCardSchema).max(KNOWLEDGE_CONTEXT_SETTING_CARDS_MAX).optional(),
    meta: knowledgeContextMetaSchema
  })
  .strict();
export type KnowledgeContextResult = z.infer<typeof knowledgeContextResultSchema>;

// ───────────────────────────── 纯函数 ─────────────────────────────

/**
 * scope 解析（§5.7.1）：显式优先；有 work_id 默认 work_then_global，否则 global。
 */
export function resolveKnowledgeContextScope(
  request: Pick<KnowledgeContextRequest, 'work_id' | 'scope'>
): KnowledgeContextScope {
  if (request.scope) return request.scope;
  return request.work_id ? 'work_then_global' : 'global';
}

/** 预算解析：显式优先，否则 800 字 / 6 条（§5.7.1） */
export function resolveKnowledgeContextBudget(
  request: Pick<KnowledgeContextRequest, 'max_chars' | 'max_entries'>
): { maxChars: number; maxEntries: number } {
  return {
    maxChars: request.max_chars ?? KNOWLEDGE_CONTEXT_DEFAULT_MAX_CHARS,
    maxEntries: request.max_entries ?? KNOWLEDGE_CONTEXT_DEFAULT_MAX_ENTRIES
  };
}

/**
 * 子图任务类型映射：仅 §5.7.1 四类子图任务进入子图；其余（kb_qa 等）跳过子图。
 * 返回 null 表示不构建子图。
 */
export const KNOWLEDGE_CONTEXT_SUBGRAPH_TASK_TYPES = ['scene_write', 'roleplay', 'plot_derive', 'duet'] as const;

export function mapKnowledgeContextSubgraphTaskType(
  taskType: string
): (typeof KNOWLEDGE_CONTEXT_SUBGRAPH_TASK_TYPES)[number] | null {
  return (KNOWLEDGE_CONTEXT_SUBGRAPH_TASK_TYPES as readonly string[]).includes(taskType)
    ? (taskType as (typeof KNOWLEDGE_CONTEXT_SUBGRAPH_TASK_TYPES)[number])
    : null;
}
