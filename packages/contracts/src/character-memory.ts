import { z } from 'zod';

// RA-2 T01 角色记忆载体契约（技术方案 §2、§4.1、§六）
// 覆盖：事件类型 / 来源、追加事件、检索参数、摘要返回。
// 服务端与契约类型对齐（CharacterMemoryEventType / CharacterMemorySource）。

const id = z.string().uuid();

export const characterMemoryEventTypeSchema = z.enum(['experience', 'told', 'decision', 'relationship']);
export type CharacterMemoryEventType = z.infer<typeof characterMemoryEventTypeSchema>;

export const characterMemorySourceSchema = z.enum(['author_confirmed', 'import']);
export type CharacterMemorySource = z.infer<typeof characterMemorySourceSchema>;

/** 事件摘要 ≤200 字（技术方案 §2.1）；空摘要无意义 */
export const memoryEventSummarySchema = z.string().min(1).max(200);

/** 完整事件返回体：append-only，软删除用 deleted_at 标记 */
export const memoryEventSchema = z
  .object({
    id,
    work_id: id,
    character_id: id,
    chapter_id: id.nullable(),
    event_type: characterMemoryEventTypeSchema,
    summary: memoryEventSummarySchema,
    source: characterMemorySourceSchema,
    source_ref: z.string().nullable(),
    occurred_at: z.string().datetime().nullable(),
    created_at: z.string().datetime(),
    created_by: id,
    deleted_at: z.string().datetime().nullable()
  })
  .strict();
export type MemoryEvent = z.infer<typeof memoryEventSchema>;

/**
 * 追加事件请求：只经作者确认或导入（技术方案 §三）。
 * source 缺省 author_confirmed；不接受 ai_inferred 等未声明值。
 */
export const appendCharacterMemoryEventSchema = z
  .object({
    character_id: id,
    chapter_id: id.optional().nullable(),
    event_type: characterMemoryEventTypeSchema,
    summary: memoryEventSummarySchema,
    source: characterMemorySourceSchema.default('author_confirmed'),
    source_ref: z.string().max(200).optional().nullable(),
    occurred_at: z.string().datetime().optional().nullable()
  })
  .strict();
export type AppendCharacterMemoryEvent = z.infer<typeof appendCharacterMemoryEventSchema>;

/**
 * 检索参数（技术方案 §4.1）：
 * limit 默认 20、上限 50；关键词最多 2 个词（空格分隔），不做 LIKE 全表扫。
 */
export const characterMemoryQuerySchema = z
  .object({
    chapter_id: id.optional(),
    event_type: characterMemoryEventTypeSchema.optional(),
    q: z
      .string()
      .max(120)
      .optional()
      .refine((value) => value === undefined || value.trim().split(/\s+/).filter(Boolean).length <= 2, {
        message: '关键词最多 2 个词'
      }),
    limit: z.number().int().min(1).max(50).default(20)
  })
  .strict();
export type CharacterMemoryQuery = z.infer<typeof characterMemoryQuerySchema>;

/** 摘要返回体：按需重建，covered_count/version 供偏差检查（技术方案 §4.2） */
export const characterMemorySummarySchema = z
  .object({
    work_id: id,
    character_id: id,
    summary: z.string().max(500),
    covered_count: z.number().int().nonnegative(),
    version: z.number().int().positive(),
    updated_at: z.string().datetime()
  })
  .strict();
export type CharacterMemorySummary = z.infer<typeof characterMemorySummarySchema>;

// ───────────────────────────── 注入（技术方案 §五） ─────────────────────────────

/** 注入预算：生成上下文总预算的 15%–20%（§五「预算」） */
export const CHARACTER_MEMORY_INJECTION_MIN_BUDGET_RATIO = 0.15;
export const CHARACTER_MEMORY_INJECTION_MAX_BUDGET_RATIO = 0.2;
/** 最近 N 条默认 5、最多 10、超限降级到 3（§五「内容」「超限降级」） */
export const CHARACTER_MEMORY_INJECTION_DEFAULT_RECENT = 5;
export const CHARACTER_MEMORY_INJECTION_MAX_EVENTS = 10;
export const CHARACTER_MEMORY_INJECTION_DEGRADED_RECENT = 3;
/** 注入字符硬上限（context budget 32000 × 20% = 6400，留余量到 8000） */
export const CHARACTER_MEMORY_INJECTION_MAX_CHARS = 8000;

/** 注入单条事件：章节近优先 + 同章 created_at 倒序后保留的最多条 */
export const characterMemoryInjectionEventSchema = z
  .object({
    event_id: id,
    /** 显示序号 = chapters.position + 1；无章节关联时 null */
    chapter_no: z.number().int().positive().nullable(),
    chapter_id: id.nullable(),
    event_type: characterMemoryEventTypeSchema,
    summary: memoryEventSummarySchema
  })
  .strict();
export type CharacterMemoryInjectionEvent = z.infer<typeof characterMemoryInjectionEventSchema>;

/** 注入单个角色：摘要 + 最近 N 条（§五「内容」）；prompt_block 由渲染层生成，不入库 */
export const characterMemoryInjectionCharacterSchema = z
  .object({
    character_id: id,
    name: z.string().min(1).max(100),
    summary: z.string().max(500).nullable(),
    covered_count: z.number().int().nonnegative(),
    version: z.number().int().positive(),
    events: z.array(characterMemoryInjectionEventSchema).max(CHARACTER_MEMORY_INJECTION_MAX_EVENTS)
  })
  .strict();
export type CharacterMemoryInjectionCharacter = z.infer<typeof characterMemoryInjectionCharacterSchema>;

/** 生成注入快照：input_summary.memory（§五）；降级只减事件数或摘要，不抛错 */
export const characterMemoryInjectionSchema = z
  .object({
    characters: z.array(characterMemoryInjectionCharacterSchema).max(10),
    total_chars: z.number().int().nonnegative().max(CHARACTER_MEMORY_INJECTION_MAX_CHARS),
    dropped_event_ids: z.array(id).max(50)
  })
  .strict();
export type CharacterMemoryInjection = z.infer<typeof characterMemoryInjectionSchema>;
