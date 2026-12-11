import { z } from 'zod';

// RA-5 T01 同场编排契约（技术方案 §4.2、§4.3、§4.4）
// 覆盖：任务组快照、创建请求、合并确认、状态机。
// 服务端与契约类型对齐（DuetGroup / DuetStatus）。

const id = z.string().uuid();

/** 任务组状态：running → partial | merged | failed（一方失败保留 partial） */
export const duetStatusSchema = z.enum(['running', 'partial', 'merged', 'failed']);
export type DuetStatus = z.infer<typeof duetStatusSchema>;

/** 创建 2 人对峙任务组：character_ids 长度必须固定为 2（第三人返回 400） */
export const createDuetTaskSchema = z
  .object({
    work_id: id,
    chapter_id: id,
    character_ids: z.array(id).length(2)
  })
  .strict();
export type CreateDuetTask = z.infer<typeof createDuetTaskSchema>;

/** 任务组快照：graph_version 对齐运行时 graphVersion */
export const duetGroupSchema = z
  .object({
    id,
    work_id: id,
    chapter_id: id,
    character_ids: z.array(id).length(2),
    status: duetStatusSchema,
    graph_version: z.string().min(1).max(64),
    created_at: z.string().datetime()
  })
  .strict();
export type DuetGroup = z.infer<typeof duetGroupSchema>;

/** 作者确认合并：confirmed 必须为 true，否则拒绝写正文 */
export const duetMergeSchema = z
  .object({
    confirmed: z.literal(true)
  })
  .strict();
export type DuetMerge = z.infer<typeof duetMergeSchema>;
