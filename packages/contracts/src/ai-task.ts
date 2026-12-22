import { z } from 'zod';

// 复用 M1/M2 基础 schema
const id = z.string().uuid();
const timestamp = z.string().datetime();

// ───────────────────────────── M3c-5 T09 生成前知识注入 ─────────────────────────────
// 依据：docs/04-功能交付档案/M3c-5-知识库增强/02-技术方案.md §3.3、§5.4
// 上限：最多 8 条、正文预算 4000 字；请求允许一次传入更多 id 以便返回 dropped。
export const KNOWLEDGE_INJECTION_MAX_ENTRIES = 8;
export const KNOWLEDGE_INJECTION_MAX_CHARS = 4000;
export const KNOWLEDGE_INJECTION_MAX_DROPPED = 32;
export const KNOWLEDGE_INJECTION_REQUEST_MAX = 32;

// ───────────────────────────── 枚举 ─────────────────────────────

export const aiTaskStatusSchema = z.enum(['queued', 'running', 'succeeded', 'failed', 'cancelled']);
// SSE 推送事件类型（含传输层包装 snapshot）
// candidate：M-Ed-2 选区 AI 产出候选（写 ai_task_events，不进 revision_sets）
export const aiTaskEventTypeSchema = z.enum(['queued', 'running', 'progress', 'candidate', 'succeeded', 'failed', 'cancelled', 'snapshot']);
// ai_task_events 表持久化类型（对齐 DB CHECK，不含 snapshot）
export const aiTaskPersistedEventTypeSchema = z.enum(['queued', 'running', 'progress', 'candidate', 'succeeded', 'failed', 'cancelled']);
// 工具标识：M3b 起工具权威移至 DB 表 ai_tools（tool_id 自由字符串，由服务端权威校验存在性）
export const aiToolSchema = z.string().min(1).max(40);
// 任务作用域：chapter（章节正文修订）/ plot（剧情推衍与结构生成）
// character（角色版图生成）/ role_profile（F11 角色资料）/ workflow_run（M4-T7 工作流运行）
// character_map（M4-T8 AI 建图：仅基于已入库角色生成关系边）
// editor（M-Ed-2 选区 AI：只产候选进 ai_task_events，接受时才物化修订集）
export const aiTaskScopeSchema = z.enum(['chapter', 'plot', 'character', 'role_profile', 'workflow_run', 'character_map', 'editor']);

export type AiTaskStatus = z.infer<typeof aiTaskStatusSchema>;
export type AiTaskEventType = z.infer<typeof aiTaskEventTypeSchema>;
export type AiTaskPersistedEventType = z.infer<typeof aiTaskPersistedEventTypeSchema>;
export type AiTool = z.infer<typeof aiToolSchema>;

// ───────────────────────────── 核心实体 ─────────────────────────────

// AI 创作任务（对齐 database/ai-task.entity.ts）
export const aiTaskSchema = z.object({
  id,
  // 工作流运行任务（scope='workflow_run'）无作品归属，可为空
  work_id: id.nullable(),
  // 章节任务必填；剧情推衍任务（scope='plot'）与工作流运行任务（scope='workflow_run'）为空
  chapter_id: id.nullable(),
  scope: aiTaskScopeSchema,
  tool: aiToolSchema,
  agent_id: id.nullable(),
  input_summary: z.record(z.unknown()),
  base_version: z.number().int().nonnegative(),
  status: aiTaskStatusSchema,
  event_seq: z.number().int().nonnegative(),
  result_revision_set_id: id.nullable(),
  error: z.record(z.unknown()).nullable(),
  attempts: z.number().int().nonnegative(),
  created_by: id,
  created_at: timestamp,
  updated_at: timestamp
});

// 任务进度事件（对齐 database/ai-task-event.entity.ts）
export const aiTaskEventSchema = z.object({
  id,
  task_id: id,
  event_seq: z.number().int().nonnegative(),
  type: aiTaskPersistedEventTypeSchema,
  payload: z.record(z.unknown()),
  created_at: timestamp
});

export type AiTask = z.infer<typeof aiTaskSchema>;
export type AiTaskEvent = z.infer<typeof aiTaskEventSchema>;

// ───────────────────────────── M4-T8 AI 建图任务（character_map） ─────────────────────────────
// 建图任务查询响应 = aiTask + 最近一次 succeeded 事件里的统计（进行中 / 失败 / 取消为 null）。
// 统计口径与 CharacterMapTaskHandler 返回值一致：considered = 合法边数，skipped_* 为各类跳过计数。
// 批次 5 T5.1（D-4=A）：未知类型回退可观测——type_fallbacks 记录回退边数与原始类型样本，
// input_truncated 标记建图输入（角色清单）是否按单次上限被截断；两者均为可选，
// 旧事件 / 旧客户端不带该字段，解析与展示行为不变。
export const CHARACTER_MAP_TYPE_FALLBACK_SAMPLE_LIMIT = 5;
export const characterMapTypeFallbackSchema = z.object({
  // 落到首个可用类型的边数（与 relations_created 同口径，只统计实际建边的回退）
  count: z.number().int().positive(),
  // 模型给出的原始类型样本（去重保序，最多 CHARACTER_MAP_TYPE_FALLBACK_SAMPLE_LIMIT 个）
  samples: z
    .array(z.string().min(1).max(120))
    .min(1)
    .max(CHARACTER_MAP_TYPE_FALLBACK_SAMPLE_LIMIT)
});
export const characterMapTaskSummarySchema = z.object({
  relations_considered: z.number().int().nonnegative(),
  relations_created: z.number().int().nonnegative(),
  relations_skipped_missing_char: z.number().int().nonnegative(),
  relations_skipped_self: z.number().int().nonnegative(),
  relations_skipped_dup: z.number().int().nonnegative(),
  relations_skipped_unknown_type: z.number().int().nonnegative(),
  type_fallbacks: characterMapTypeFallbackSchema.optional(),
  input_truncated: z.boolean().optional()
});
export const characterMapTaskSchema = aiTaskSchema.extend({
  summary: characterMapTaskSummarySchema.nullable()
});

export type CharacterMapTaskSummary = z.infer<typeof characterMapTaskSummarySchema>;
export type CharacterMapTypeFallback = z.infer<typeof characterMapTypeFallbackSchema>;
export type CharacterMapTask = z.infer<typeof characterMapTaskSchema>;

// ───────────────────────────── 请求 Schema ─────────────────────────────

// 发起 AI 创作任务
export const createAiTaskRequestSchema = z.object({
  tool: aiToolSchema,
  input_summary: z.record(z.unknown()).default({}),
  idempotency_key: z.string().min(1).max(128)
});
export const listAiTasksQuerySchema = z.object({
  status: aiTaskStatusSchema.optional(),
  page: z.coerce.number().int().positive().optional(),
  page_size: z.coerce.number().int().positive().max(100).optional()
});
// SSE 补取参数（since 与 Last-Event-ID 等价）
export const listAiTaskEventsQuerySchema = z.object({
  since: z.coerce.number().int().nonnegative().optional()
});

export type CreateAiTaskRequest = z.infer<typeof createAiTaskRequestSchema>;
export type ListAiTasksQuery = z.infer<typeof listAiTasksQuerySchema>;
export type ListAiTaskEventsQuery = z.infer<typeof listAiTaskEventsQuerySchema>;

// ── 生成前知识注入（02 §3.3） ──
// 存放在 ai_tasks.input_summary.knowledge_injection；创建任务时服务端校验并写入，
// processor 读取前再次校验，失败按空注入处理。
export const knowledgeInjectionRefSchema = z.object({
  entry_id: z.string().uuid(),
  title: z.string().max(200),
  entry_type: z.string().max(32),
  excerpt: z.string().max(400),
  source: z.enum(['manual', 'recommend']),
  reason: z.string().max(200).optional()
});
export type KnowledgeInjectionRef = z.infer<typeof knowledgeInjectionRefSchema>;

export const knowledgeInjectionSchema = z.object({
  refs: z.array(knowledgeInjectionRefSchema).max(KNOWLEDGE_INJECTION_MAX_ENTRIES),
  total_chars: z.number().int().nonnegative().max(KNOWLEDGE_INJECTION_MAX_CHARS),
  dropped_entry_ids: z.array(z.string().uuid()).max(KNOWLEDGE_INJECTION_MAX_DROPPED)
});
export type KnowledgeInjection = z.infer<typeof knowledgeInjectionSchema>;

// 服务端解析快照（写入 input_summary.knowledgePack，仅审计/重放）：
// entry_ids / labels 供生成前确认条与重放使用，不持久化原文。
export const knowledgePackSchema = z
  .object({
    entry_ids: z.array(id).max(KNOWLEDGE_INJECTION_MAX_ENTRIES),
    labels: z.record(z.string()),
    total_chars: z.number().int().nonnegative().max(KNOWLEDGE_INJECTION_MAX_CHARS),
    dropped_entry_ids: z.array(id).max(KNOWLEDGE_INJECTION_MAX_DROPPED)
  })
  .strict();
export type KnowledgePack = z.infer<typeof knowledgePackSchema>;

// GET /works/:workId/knowledge/injection?entry_ids=a,b,c
// 请求最多 32 个 id（便于展示超限 dropped），服务端解析后仍限制 8 条 / 4000 字。
export const knowledgeInjectionQuerySchema = z
  .object({
    entry_ids: z
      .string()
      .min(1)
      .transform((value) =>
        value
          .split(',')
          .map((item) => item.trim())
          .filter((item) => item.length > 0)
      )
      .pipe(z.array(id).min(1).max(KNOWLEDGE_INJECTION_REQUEST_MAX))
  })
  .strict();
export type KnowledgeInjectionQuery = z.infer<typeof knowledgeInjectionQuerySchema>;

// ───────────────────────────── 响应 Schema ─────────────────────────────

export const createAiTaskResponseSchema = z.object({ task: aiTaskSchema });
export const getAiTaskResponseSchema = z.object({ task: aiTaskSchema });
export const retryAiTaskResponseSchema = z.object({ task: aiTaskSchema });
export const cancelAiTaskResponseSchema = z.object({ task: aiTaskSchema });
export const listAiTasksResponseSchema = z.object({
  tasks: z.array(aiTaskSchema),
  total: z.number().int().nonnegative(),
  page: z.number().int().positive(),
  page_size: z.number().int().positive()
});
export const listAiTaskEventsResponseSchema = z.object({
  events: z.array(aiTaskEventSchema)
});

export type CreateAiTaskResponse = z.infer<typeof createAiTaskResponseSchema>;
export type GetAiTaskResponse = z.infer<typeof getAiTaskResponseSchema>;
export type RetryAiTaskResponse = z.infer<typeof retryAiTaskResponseSchema>;
export type CancelAiTaskResponse = z.infer<typeof cancelAiTaskResponseSchema>;
export type ListAiTasksResponse = z.infer<typeof listAiTasksResponseSchema>;
export type ListAiTaskEventsResponse = z.infer<typeof listAiTaskEventsResponseSchema>;
