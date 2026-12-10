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
