import { z } from 'zod';
import {
  knowledgeConflictPolicySchema,
  knowledgeEntryTypeSchema,
  knowledgeScopeSchema
} from './knowledge';
import { effectiveModelResponseSchema } from './model-binding';

// ============================================================================
// M3c-3 知识库作业与 SSE 事件契约（F2 §3.1~§3.4、§4.5、§4.6）
//
// 作业：ingest | structure | outline | export_markdown | export_backup |
//       import_markdown | restore_backup | tag_suggest
// tag_suggest 为 M3c-5 T05 新增：批量标签建议作业，result 记录
// suggested / written / entry_count（不存原文）。
// 状态：queued | running | succeeded | failed | cancelled
// SSE 事件 type：queued | running | progress | succeeded | failed | cancelled
// 断线重放：`Last-Event-ID` 与 `?after_seq=`
// ============================================================================

const id = z.string().uuid();
const timestamp = z.string().datetime();

export const KNOWLEDGE_JOB_ENTRY_IDS_MAX = 200; // 导出 entry_ids 上限
export const KNOWLEDGE_JOB_FILE_COUNT_MAX = 10; // 单次上传 / 导入文件数上限

// ───────────────────────────── 作业枚举（§3.2） ─────────────────────────────

export const knowledgeJobKindSchema = z.enum([
  'ingest',
  'structure',
  'outline',
  'export_markdown',
  'export_backup',
  'import_markdown',
  'restore_backup',
  'tag_suggest',
  // 接口契约 §5.7.2 库务 Job：kind 即 kb.* 工具名，与 M3c-3 作业共用 knowledge_jobs 存储
  'kb.type_detect',
  'kb.structure',
  'kb.auto_tag',
  'kb.link_suggest',
  'kb.consistency_check'
]);
export type KnowledgeJobKind = z.infer<typeof knowledgeJobKindSchema>;

export const knowledgeJobStatusSchema = z.enum(['queued', 'running', 'succeeded', 'failed', 'cancelled']);
export type KnowledgeJobStatus = z.infer<typeof knowledgeJobStatusSchema>;

// ───────────────────────────── 进度（§3.3） ─────────────────────────────

export const knowledgeJobProgressSchema = z
  .object({
    stage: z.string().trim().min(1).max(100),
    processed: z.number().int().nonnegative(),
    total: z.number().int().nonnegative(),
    percent: z.number().int().min(0).max(100)
  })
  .strict();
export type KnowledgeJobProgress = z.infer<typeof knowledgeJobProgressSchema>;

// ───────────────────────────── 作业实体（§3.3） ─────────────────────────────

export const knowledgeJobSchema = z
  .object({
    id,
    kind: knowledgeJobKindSchema,
    status: knowledgeJobStatusSchema,
    library_scope: knowledgeScopeSchema,
    work_id: id.optional(),
    entry_id: id.optional(),
    // 接口契约 §5.7.3：库务 Job 暴露执行 Agent（M3c-3 作业无绑定，为 null）
    agent_id: id.nullable().optional(),
    // 接口契约 §5.7.3/§5.7.5：消费状态（未消费为 null；M3c-3 作业不消费，省略）
    consumed_at: timestamp.nullable().optional(),
    consume_action: z.enum(['accept', 'dismiss']).nullable().optional(),
    progress: knowledgeJobProgressSchema,
    result: z.record(z.unknown()),
    error: z
      .object({
        code: z.string().trim().min(1).max(128),
        message: z.string().max(500),
        reason: z.string().max(200).optional()
      })
      .strict()
      .nullable(),
    created_at: timestamp,
    finished_at: timestamp.nullable()
  })
  .strict();
export type KnowledgeJob = z.infer<typeof knowledgeJobSchema>;

// ───────────────────────────── SSE 事件（§4.5） ─────────────────────────────

export const knowledgeJobEventTypeSchema = z.enum([
  'queued',
  'running',
  'progress',
  'succeeded',
  'failed',
  'cancelled'
]);
export type KnowledgeJobEventType = z.infer<typeof knowledgeJobEventTypeSchema>;

// 断线重放查询参数：`?after_seq=<number>`（`Last-Event-ID` 头等价）
export const knowledgeJobReplayQuerySchema = z
  .object({
    after_seq: z.coerce.number().int().nonnegative().optional()
  })
  .strict();
export type KnowledgeJobReplayQuery = z.infer<typeof knowledgeJobReplayQuerySchema>;

// SSE 事件负载：seq 为单调递增序列号（供 Last-Event-ID / after_seq 重放）
export const knowledgeJobEventSchema = z
  .object({
    seq: z.number().int().nonnegative(),
    type: knowledgeJobEventTypeSchema,
    job_id: id,
    progress: knowledgeJobProgressSchema.optional(),
    payload: z.record(z.unknown()).optional(),
    at: timestamp
  })
  .strict();
export type KnowledgeJobEvent = z.infer<typeof knowledgeJobEventSchema>;

// ───────────────────────────── 上传响应（§4.5） ─────────────────────────────

export const knowledgeUploadJobItemSchema = z
  .object({
    job_id: id,
    file_name: z.string().trim().min(1).max(255),
    status: knowledgeJobStatusSchema
  })
  .strict();
export type KnowledgeUploadJobItem = z.infer<typeof knowledgeUploadJobItemSchema>;

export const knowledgeUploadRejectedItemSchema = z
  .object({
    file_name: z.string().trim().min(1).max(255),
    code: z.string().trim().min(1).max(128),
    message: z.string().max(500)
  })
  .strict();
export type KnowledgeUploadRejectedItem = z.infer<typeof knowledgeUploadRejectedItemSchema>;

export const knowledgeUploadResponseSchema = z
  .object({
    jobs: z.array(knowledgeUploadJobItemSchema),
    rejected: z.array(knowledgeUploadRejectedItemSchema)
  })
  .strict();
export type KnowledgeUploadResponse = z.infer<typeof knowledgeUploadResponseSchema>;

// ───────────────────────────── 导出请求（§4.6） ─────────────────────────────

export const knowledgeExportRequestSchema = z
  .object({
    scope: knowledgeScopeSchema,
    work_id: id.optional(),
    entry_ids: z.array(id).max(KNOWLEDGE_JOB_ENTRY_IDS_MAX).optional(),
    types: z.array(knowledgeEntryTypeSchema).optional(),
    tag_ids: z.array(id).optional(),
    format: z.literal('markdown')
  })
  .strict();
export type KnowledgeExportRequest = z.infer<typeof knowledgeExportRequestSchema>;

// ───────────────────────────── Markdown 导入 preview / commit（§4.6） ─────────────────────────────

export const knowledgeImportPreviewFileSchema = z
  .object({
    file_name: z.string().trim().min(1).max(255),
    title: z.string().max(200),
    entry_type: knowledgeEntryTypeSchema,
    excerpt: z.string().max(160),
    size: z.number().int().nonnegative(),
    conflict: z.enum(['duplicate', 'name_collision', 'new']).default('new')
  })
  .strict();
export type KnowledgeImportPreviewFile = z.infer<typeof knowledgeImportPreviewFileSchema>;

export const knowledgeImportConflictSchema = z
  .object({
    file_index: z.number().int().nonnegative(),
    file_name: z.string().trim().min(1).max(255),
    reason: z.enum(['duplicate', 'name_collision'])
  })
  .strict();
export type KnowledgeImportConflict = z.infer<typeof knowledgeImportConflictSchema>;

export const knowledgeImportSummarySchema = z
  .object({
    total: z.number().int().nonnegative(),
    duplicate: z.number().int().nonnegative(),
    name_collision: z.number().int().nonnegative(),
    new: z.number().int().nonnegative(),
    failed: z.number().int().nonnegative()
  })
  .strict();
export type KnowledgeImportSummary = z.infer<typeof knowledgeImportSummarySchema>;

export const knowledgeImportPreviewResponseSchema = z
  .object({
    preview_id: id,
    files: z.array(knowledgeImportPreviewFileSchema),
    conflicts: z.array(knowledgeImportConflictSchema),
    summary: knowledgeImportSummarySchema
  })
  .strict();
export type KnowledgeImportPreviewResponse = z.infer<typeof knowledgeImportPreviewResponseSchema>;

export const knowledgeImportResolutionSchema = z
  .object({
    file_index: z.number().int().nonnegative(),
    action: knowledgeConflictPolicySchema
  })
  .strict();
export type KnowledgeImportResolution = z.infer<typeof knowledgeImportResolutionSchema>;

export const knowledgeImportCommitRequestSchema = z
  .object({
    preview_id: id,
    policy: knowledgeConflictPolicySchema,
    resolutions: z.array(knowledgeImportResolutionSchema).optional(),
    idempotency_key: z.string().trim().min(1).max(128).optional()
  })
  .strict();
export type KnowledgeImportCommitRequest = z.infer<typeof knowledgeImportCommitRequestSchema>;

// ───────────────────────────── 作业请求通用（Idempotency-Key 头，§3.4） ─────────────────────────────

export const knowledgeIdempotencyKeySchema = z.string().trim().min(1).max(128);
export type KnowledgeIdempotencyKey = z.infer<typeof knowledgeIdempotencyKeySchema>;

// ───────────────────────────── 作业列表过滤（§4.5） ─────────────────────────────

export const knowledgeJobListQuerySchema = z
  .object({
    scope: knowledgeScopeSchema.optional(),
    work_id: id.optional(),
    kind: knowledgeJobKindSchema.optional(),
    status: knowledgeJobStatusSchema.optional()
  })
  .strict();
export type KnowledgeJobListQuery = z.infer<typeof knowledgeJobListQuerySchema>;

// ============================================================================
// 接口契约 §5.7.2 库务 Agent Job（创建）
//
// 触发源：知识库模块挂载 Agent 设计 §3.2/§3.3；接口契约 §5.7.2。
// - kind 即 kb.* 工具名；`entry_id` 与 `entry_ids` 互斥（仅 entry_id 视为批量 1）。
// - 批量上限按 kind 冻结（见 KNOWLEDGE_AGENT_JOB_BATCH_LIMITS）；超限 422 BATCH_LIMIT_EXCEEDED。
// - 执行 Agent 解析序：请求 agent_id → 工具默认绑定 → 系统内置兜底（解析结果写入任务 agent_id）。
// - payload 不承载自由模型名覆盖（换模走 Agent）。
// ============================================================================

export const knowledgeAgentJobKindSchema = z.enum([
  'kb.type_detect',
  'kb.structure',
  'kb.auto_tag',
  'kb.link_suggest',
  'kb.consistency_check'
]);
export type KnowledgeAgentJobKind = z.infer<typeof knowledgeAgentJobKindSchema>;

/** 单 Job 批量上限（§5.7.2 冻结；超限 422 BATCH_LIMIT_EXCEEDED） */
export const KNOWLEDGE_AGENT_JOB_BATCH_LIMITS: Readonly<Record<KnowledgeAgentJobKind, number>> = {
  'kb.auto_tag': 50,
  'kb.type_detect': 50,
  'kb.structure': 20,
  'kb.link_suggest': 20,
  'kb.consistency_check': 10
};

/** 请求体 entry_ids 的 schema 级上限（取各 kind 最大值；按 kind 的上限由服务层校验） */
export const KNOWLEDGE_AGENT_JOB_ENTRY_IDS_MAX = 50;

export const knowledgeAgentJobCreateRequestSchema = z
  .object({
    kind: knowledgeAgentJobKindSchema,
    entry_id: id.optional(),
    entry_ids: z.array(id).min(1).max(KNOWLEDGE_AGENT_JOB_ENTRY_IDS_MAX).optional(),
    work_id: id.optional(),
    agent_id: id.optional(),
    payload: z.record(z.unknown()).optional()
  })
  .strict()
  .superRefine((value, ctx) => {
    if (value.entry_id && value.entry_ids) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['entry_ids'],
        message: 'entry_id 与 entry_ids 互斥'
      });
      return;
    }
    if (!value.entry_id && !value.entry_ids) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['entry_id'],
        message: 'entry_id 与 entry_ids 至少提供一个'
      });
    }
  });
export type KnowledgeAgentJobCreateRequest = z.infer<typeof knowledgeAgentJobCreateRequestSchema>;

/** 创建响应（§5.7.2）：对外一个父 job_id；内部可按条/chunk 拆分子执行 */
export const knowledgeAgentJobCreateResponseSchema = z
  .object({
    job_id: id,
    status: z.enum(['queued', 'running']),
    agent_id: id,
    progress: z
      .object({
        done: z.number().int().nonnegative(),
        total: z.number().int().nonnegative()
      })
      .strict()
      .optional()
  })
  .strict();
export type KnowledgeAgentJobCreateResponse = z.infer<typeof knowledgeAgentJobCreateResponseSchema>;

// ============================================================================
// 接口契约 §5.7.5 apply / dismiss（消费）
//
// - apply：把 `result` 中选定部分写入 L0；`fields` 为可选子集，缺省按 kind 全量可应用字段。
// - tag_mode 仅对 tags 生效，缺省 merge_empty_only（不覆盖已有人工标签）。
// - 幂等：已 apply 再次 apply → 200 回放；已 dismiss 再 apply → 409 ALREADY_CONSUMED；
//   `JOB_IN_FLIGHT` 状态机之外不新增状态值，消费状态由 `consumed_at` / `consume_action` 表达。
// ============================================================================

/** apply 可应用字段（§5.7.5） */
export const KNOWLEDGE_JOB_APPLY_FIELDS = ['type', 'structured', 'tags', 'links'] as const;
export const knowledgeJobApplyFieldSchema = z.enum(KNOWLEDGE_JOB_APPLY_FIELDS);
export type KnowledgeJobApplyField = z.infer<typeof knowledgeJobApplyFieldSchema>;

/** 标签合并模式（§5.7.5）：缺省 merge_empty_only（不覆盖已有人工 tags） */
export const KNOWLEDGE_JOB_TAG_MODES = ['merge_empty_only', 'merge_add', 'replace'] as const;
export const knowledgeJobTagModeSchema = z.enum(KNOWLEDGE_JOB_TAG_MODES);
export type KnowledgeJobTagMode = z.infer<typeof knowledgeJobTagModeSchema>;

export const knowledgeJobApplyRequestSchema = z
  .object({
    fields: z.array(knowledgeJobApplyFieldSchema).min(1).max(KNOWLEDGE_JOB_APPLY_FIELDS.length).optional(),
    tag_mode: knowledgeJobTagModeSchema.optional()
  })
  .strict();
export type KnowledgeJobApplyRequest = z.infer<typeof knowledgeJobApplyRequestSchema>;

/** 消费动作：apply=accept / dismiss（与 `consume_action` 同值域，§5.7.5） */
export const knowledgeJobConsumeActionSchema = z.enum(['accept', 'dismiss']);
export type KnowledgeJobConsumeAction = z.infer<typeof knowledgeJobConsumeActionSchema>;

/**
 * apply / dismiss 响应（§5.7.5「data 含更新后的 entry 摘要或 patch 摘要」）。
 * dismiss 不写库，`applied` 为空数组。
 */
export const knowledgeJobAppliedEntrySchema = z
  .object({
    entry_id: id,
    fields: z.array(knowledgeJobApplyFieldSchema)
  })
  .strict();
export type KnowledgeJobAppliedEntry = z.infer<typeof knowledgeJobAppliedEntrySchema>;

export const knowledgeJobConsumeResponseSchema = z
  .object({
    job_id: id,
    consume_action: knowledgeJobConsumeActionSchema,
    consumed_at: timestamp,
    applied: z.array(knowledgeJobAppliedEntrySchema)
  })
  .strict();
export type KnowledgeJobConsumeResponse = z.infer<typeof knowledgeJobConsumeResponseSchema>;

// ============================================================================
// 接口契约 §5.7.4 各 kind 的 `result` 产物（不直写 L0，apply 时才落库）
//
// 单条目：payload 字段平铺在 `result`；批量：`result.items = [{entry_id, ...payload}]`，
// 另可带 `result.meta`（执行 Agent / Context 注入等侧车信息，消费方忽略）。
// ============================================================================

export const knowledgeTypeDetectPayloadSchema = z
  .object({
    type: knowledgeEntryTypeSchema,
    confidence: z.number().min(0).max(1).optional(),
    reason: z.string().max(500).optional(),
    alternatives: z
      .array(
        z
          .object({
            type: knowledgeEntryTypeSchema,
            score: z.number().min(0).max(1)
          })
          .strict()
      )
      .max(5)
      .optional()
  })
  .strict();
export type KnowledgeTypeDetectPayload = z.infer<typeof knowledgeTypeDetectPayloadSchema>;

export const knowledgeStructurePayloadSchema = z
  .object({
    type: knowledgeEntryTypeSchema,
    structured: z.record(z.unknown()),
    warnings: z.array(z.string().max(200)).optional()
  })
  .strict();
export type KnowledgeStructurePayload = z.infer<typeof knowledgeStructurePayloadSchema>;

/** `suggestions[]` 与 §5.4 建议项对齐（仅保留 apply 需要的字段，其余允许透传） */
export const knowledgeAutoTagSuggestionSchema = z
  .object({
    name: z.string().trim().min(1).max(40),
    slug: z.string().trim().max(40).optional(),
    category: z.string().trim().max(16).optional(),
    confidence: z.number().min(0).max(1).optional(),
    source: z.string().max(24).optional(),
    reason: z.string().max(500).nullable().optional()
  })
  .passthrough();
export type KnowledgeAutoTagSuggestion = z.infer<typeof knowledgeAutoTagSuggestionSchema>;

export const knowledgeAutoTagPayloadSchema = z
  .object({
    suggestions: z.array(knowledgeAutoTagSuggestionSchema),
    new_tag_candidates: z.array(knowledgeAutoTagSuggestionSchema),
    prefilled: z.array(knowledgeAutoTagSuggestionSchema).optional(),
    llm_dropped: z.boolean().optional()
  })
  .strict();
export type KnowledgeAutoTagPayload = z.infer<typeof knowledgeAutoTagPayloadSchema>;

export const knowledgeLinkSuggestItemSchema = z
  .object({
    target_entry_id: id,
    relation: z.string().trim().max(32).optional(),
    score: z.number().min(0).max(1).optional(),
    reason: z.string().max(500).optional()
  })
  .strict();
export type KnowledgeLinkSuggestItem = z.infer<typeof knowledgeLinkSuggestItemSchema>;

export const knowledgeLinkSuggestPayloadSchema = z
  .object({
    links: z.array(knowledgeLinkSuggestItemSchema)
  })
  .strict();
export type KnowledgeLinkSuggestPayload = z.infer<typeof knowledgeLinkSuggestPayloadSchema>;

/** 一致性级别与既有 consistency_findings.severity 同口径（P0/P1/P2） */
export const knowledgeConsistencyLevelSchema = z.enum(['P0', 'P1', 'P2']);
export type KnowledgeConsistencyLevel = z.infer<typeof knowledgeConsistencyLevelSchema>;

export const knowledgeConsistencyFindingSchema = z
  .object({
    level: knowledgeConsistencyLevelSchema,
    entry_id: id.optional(),
    chapter_id: id.optional(),
    message: z.string().trim().min(1).max(500),
    evidence: z.string().max(500).optional()
  })
  .strict();
export type KnowledgeConsistencyFinding = z.infer<typeof knowledgeConsistencyFindingSchema>;

export const knowledgeConsistencyPayloadSchema = z
  .object({
    findings: z.array(knowledgeConsistencyFindingSchema)
  })
  .strict();
export type KnowledgeConsistencyPayload = z.infer<typeof knowledgeConsistencyPayloadSchema>;

/** 批量结果项：entry_id + 对应 kind 的 payload 字段 */
export const knowledgeAgentJobBatchItemSchema = z
  .object({ entry_id: id })
  .passthrough();
export type KnowledgeAgentJobBatchItem = z.infer<typeof knowledgeAgentJobBatchItemSchema>;

/**
 * D-6 信任自动标侧车（§5.7.5）：仅作者 `trust_auto_tag=on` 且 kind=`kb.auto_tag` 时出现。
 * - `applied`：Job 成功后已自动 apply 一次（`tag_mode=merge_empty_only`）；
 * - `failed`：自动 apply 失败，不阻断 Job 成功，`error` 记录原因供排障与前端提示。
 */
export const knowledgeAutoApplyMetaSchema = z
  .object({
    status: z.enum(['applied', 'failed']),
    tag_mode: knowledgeJobTagModeSchema,
    /** 实际写入标签的条目数（已在标签模式的整体跳过语义下扣减） */
    applied_count: z.number().int().nonnegative(),
    entry_ids: z.array(id),
    error: z.string().max(500).optional()
  })
  .strict();
export type KnowledgeAutoApplyMeta = z.infer<typeof knowledgeAutoApplyMetaSchema>;

/** result.meta 侧车（执行 Agent / ContextPort 注入痕迹；apply 忽略） */
export const knowledgeAgentJobResultMetaSchema = z
  .object({
    agent_id: id.optional(),
    agent_source: z.enum(['request', 'tool', 'fallback']).optional(),
    agent_fallback: z.boolean().optional(),
    entry_count: z.number().int().nonnegative().optional(),
    context_entry_ids: z.array(id).optional(),
    context_truncated: z.boolean().optional(),
    context_error: z.string().max(128).optional(),
    /** D-6：信任自动标结果（仅 `kb.auto_tag` 且开关 on 时写入） */
    auto_apply: knowledgeAutoApplyMetaSchema.optional(),
    /**
     * 模型配置中心：逐请求解析快照（仅 LLM 类 kb.* 且模型中心开关开启、解析成功时写入）。
     * 口径与 AI 任务 `input_summary.model_resolution` 一致；不含模板/凭据。
     */
    model_resolution: effectiveModelResponseSchema.optional()
  })
  .strict();
export type KnowledgeAgentJobResultMeta = z.infer<typeof knowledgeAgentJobResultMetaSchema>;
