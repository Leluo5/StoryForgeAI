import { z } from 'zod';

// ───────────────────────────── 角色版图变更事件（P1-10） ─────────────────────────────
// 依据：docs/01-产品与设计/子图图谱-卷S3-多Agent运行时.md#part-s3-realtime 二、变更事件模型
// 口径：与前端 apps/web/src/character/character-realtime.ts 的归一事件逐字对齐——
//   node_upsert / node_remove / edge_upsert / edge_rebuild / alias_change；
// 传输层额外包装 snapshot（连接基线）与 resync（重放窗口失效，客户端应重拉 board）。
// 事件不落表：Redis Stream 有界保留（MAXLEN）+ 客户端 Last-Event-ID/since_seq 重放；
// 超出保留窗口返回 resync 而不是静默丢帧。

const id = z.string().uuid();
const timestamp = z.string().datetime();

/** 领域事件类型（与前端归一字段一致，不含传输层包装） */
export const characterGraphChangeEventTypeSchema = z.enum([
  'node_upsert',
  'node_remove',
  'edge_upsert',
  'edge_rebuild',
  'alias_change'
]);

/** SSE 帧类型（领域事件 + 传输层 snapshot / resync） */
export const characterGraphEventTypeSchema = z.enum([
  'node_upsert',
  'node_remove',
  'edge_upsert',
  'edge_rebuild',
  'alias_change',
  'snapshot',
  'resync'
]);

/** 事件来源（排障与审计用；不参与前端合并） */
export const characterGraphEventSourceSchema = z.enum([
  'character',
  'relation',
  'relation_type',
  'character_map'
]);

/**
 * 事件载荷：字段与前端 `CharacterGraphChangeEvent` 的 `characterId` / `workId` 语义对齐
 * （SSE 数据为 snake_case，前端适配层映射为 camelCase）。
 * - node_upsert / node_remove / alias_change：character_id 必填
 * - edge_upsert：character_id = 关系源角色（前端按「源角色出边重算」处理），relation_id 可选
 * - edge_rebuild：无 character_id，客户端整图重拉
 */
export const characterGraphChangeEventPayloadSchema = z.object({
  character_id: id.optional(),
  relation_id: id.optional(),
  reason: z.string().trim().min(1).max(64).optional(),
  source: characterGraphEventSourceSchema.optional()
});

/** 单条版图变更事件（SSE data 帧的完整形态） */
export const characterGraphChangeEventSchema = z.object({
  /** 稳定事件标识：`{work_id}:{seq}`，重放时不变，供客户端去重 */
  event_id: z.string().min(1).max(160),
  /** 作品内单调递增序号（Redis INCR；降级时退回进程内计数），SSE 帧 `id:` 即此值 */
  seq: z.number().int().positive(),
  work_id: id,
  /** 受影响视图；null = 该作品全部视图（当前角色/关系变更均为作品级广播） */
  view_id: id.nullable(),
  type: characterGraphEventTypeSchema,
  payload: characterGraphChangeEventPayloadSchema,
  at: timestamp
});

/** SSE 重放查询：since_seq 与 Last-Event-ID 等价，取两者较大值 */
export const characterGraphEventsQuerySchema = z.object({
  since_seq: z.coerce.number().int().nonnegative().optional()
});

export type CharacterGraphChangeEventType = z.infer<typeof characterGraphChangeEventTypeSchema>;
export type CharacterGraphEventType = z.infer<typeof characterGraphEventTypeSchema>;
export type CharacterGraphEventSource = z.infer<typeof characterGraphEventSourceSchema>;
export type CharacterGraphChangeEventPayload = z.infer<typeof characterGraphChangeEventPayloadSchema>;
export type CharacterGraphChangeEvent = z.infer<typeof characterGraphChangeEventSchema>;
export type CharacterGraphEventsQuery = z.infer<typeof characterGraphEventsQuerySchema>;
