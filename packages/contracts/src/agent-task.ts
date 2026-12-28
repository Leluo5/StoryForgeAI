import { z } from 'zod';

// ─────────────────────────────────────────────────────────────────────────
// Agent 任务浮窗 P0 契约（技术方案 §3 / §7）
// 一次任务一个会话：会话（agent_task_sessions）+ 消息（agent_task_messages）
// + 候选（agent_task_candidates）+ 事件（agent_task_events）。
// 本文件只放「枚举、形状、请求/响应 Schema 与错误码」，不读 env、不依赖 apps/*。
// ─────────────────────────────────────────────────────────────────────────

const uuid = z.string().uuid();
const isoDateTime = z.string().datetime({ offset: true });

/** 单条消息正文上限（与浮窗输入框一致） */
export const AGENT_TASK_MESSAGE_MAX_CHARS = 20000;

// ───────────────────────────── 枚举 ─────────────────────────────

/** 任务作用域：生成任务（chapter/editor/plot/character）与专用任务（role_profile/workflow_run/character_map/knowledge_job） */
export const AGENT_TASK_SCOPES = [
  'chapter',
  'editor',
  'plot',
  'character',
  'role_profile',
  'workflow_run',
  'character_map',
  'knowledge_job'
] as const;
export const agentTaskScopeSchema = z.enum(AGENT_TASK_SCOPES);
export type AgentTaskScope = z.infer<typeof agentTaskScopeSchema>;

/** 生成任务作用域 */
export const AGENT_TASK_GENERATION_SCOPES = ['chapter', 'editor', 'plot', 'character'] as const;
/** 专用任务作用域 */
export const AGENT_TASK_SPECIALIZED_SCOPES = ['role_profile', 'workflow_run', 'character_map', 'knowledge_job'] as const;

export function isAgentTaskSpecializedScope(scope: AgentTaskScope): boolean {
  return (AGENT_TASK_SPECIALIZED_SCOPES as readonly string[]).includes(scope);
}

/** 发起入口：编辑器、工作台、剧情、角色、知识库 */
export const AGENT_TASK_ENTRIES = ['editor', 'workbench', 'plot', 'character', 'knowledge'] as const;
export const agentTaskEntrySchema = z.enum(AGENT_TASK_ENTRIES);
export type AgentTaskEntry = z.infer<typeof agentTaskEntrySchema>;

/** 生效通道：平台通道 / 模型通道 */
export const AGENT_TASK_CHANNELS = ['platform', 'model'] as const;
export const agentTaskChannelSchema = z.enum(AGENT_TASK_CHANNELS);
export type AgentTaskChannel = z.infer<typeof agentTaskChannelSchema>;

/** 通道来源：默认平台 / 手动切平台 / 手动切模型 / 平台用量限制回退 */
export const AGENT_TASK_CHANNEL_SOURCES = [
  'default_platform',
  'manual_platform',
  'manual_model',
  'quota_fallback'
] as const;
export const agentTaskChannelSourceSchema = z.enum(AGENT_TASK_CHANNEL_SOURCES);
export type AgentTaskChannelSource = z.infer<typeof agentTaskChannelSourceSchema>;

export const AGENT_TASK_SESSION_STATUSES = ['running', 'idle', 'failed', 'cancelled'] as const;
export const agentTaskSessionStatusSchema = z.enum(AGENT_TASK_SESSION_STATUSES);
export type AgentTaskSessionStatus = z.infer<typeof agentTaskSessionStatusSchema>;

export const AGENT_TASK_MESSAGE_ROLES = ['user', 'assistant'] as const;
export const agentTaskMessageRoleSchema = z.enum(AGENT_TASK_MESSAGE_ROLES);
export type AgentTaskMessageRole = z.infer<typeof agentTaskMessageRoleSchema>;

export const AGENT_TASK_MESSAGE_STATUSES = ['queued', 'running', 'streaming', 'succeeded', 'failed'] as const;
export const agentTaskMessageStatusSchema = z.enum(AGENT_TASK_MESSAGE_STATUSES);
export type AgentTaskMessageStatus = z.infer<typeof agentTaskMessageStatusSchema>;

/** 候选生成方式：转换当前输出（不调用模型）/ 重新调用 Agent（按当前通道再执行一轮） */
export const AGENT_TASK_CANDIDATE_MODES = ['convert', 'rerun'] as const;
export const agentTaskCandidateModeSchema = z.enum(AGENT_TASK_CANDIDATE_MODES);
export type AgentTaskCandidateMode = z.infer<typeof agentTaskCandidateModeSchema>;

/** 候选类别：生成任务候选 / 专用任务执行前草案 */
export const AGENT_TASK_CANDIDATE_KINDS = ['generation', 'specialized_draft'] as const;
export const agentTaskCandidateKindSchema = z.enum(AGENT_TASK_CANDIDATE_KINDS);
export type AgentTaskCandidateKind = z.infer<typeof agentTaskCandidateKindSchema>;

export const AGENT_TASK_CANDIDATE_STATUSES = ['pending', 'confirmed', 'failed'] as const;
export const agentTaskCandidateStatusSchema = z.enum(AGENT_TASK_CANDIDATE_STATUSES);
export type AgentTaskCandidateStatus = z.infer<typeof agentTaskCandidateStatusSchema>;

/** 持久化事件类型（对齐 DB CHECK，不含 SSE 传输包装） */
export const AGENT_TASK_PERSISTED_EVENT_TYPES = [
  'message_delta',
  'message_completed',
  'turn_failed',
  'channel_switched',
  'channel_fallback',
  'candidate_created',
  'candidate_confirmed',
  'session_status'
] as const;
export const agentTaskPersistedEventTypeSchema = z.enum(AGENT_TASK_PERSISTED_EVENT_TYPES);
export type AgentTaskPersistedEventType = z.infer<typeof agentTaskPersistedEventTypeSchema>;

// ───────────────────────────── 错误码 ─────────────────────────────

/**
 * 浮窗业务错误码（技术方案 §7.2）。
 * 平台错误分类与模型回退只认这里的显式错误码：只有 PLATFORM_USAGE_LIMITED 触发自动回退。
 */
export const AGENT_TASK_ERROR_CODES = {
  SESSION_NOT_FOUND: 'AGENT_SESSION_NOT_FOUND',
  SESSION_CANCELLED: 'AGENT_SESSION_CANCELLED',
  AGENT_NOT_FOUND: 'AGENT_NOT_FOUND',
  WORK_NOT_FOUND: 'WORK_NOT_FOUND',
  CHAPTER_NOT_FOUND: 'CHAPTER_NOT_FOUND',
  AGENT_LOCKED: 'AGENT_LOCKED',
  CHANNEL_SWITCH_INVALID: 'AGENT_CHANNEL_SWITCH_INVALID',
  MODEL_FALLBACK_UNAVAILABLE: 'AGENT_MODEL_FALLBACK_UNAVAILABLE',
  CANDIDATE_INVALID: 'AGENT_CANDIDATE_INVALID',
  SPECIALIZED_NOT_EXECUTED: 'AGENT_SPECIALIZED_NOT_EXECUTED',
  MODEL_NOT_CONFIGURED: 'MODEL_NOT_CONFIGURED',
  MODEL_PROVIDER_ERROR: 'MODEL_PROVIDER_ERROR',
  TASK_WINDOW_DISABLED: 'AGENT_TASK_WINDOW_DISABLED',
  PLATFORM_USAGE_LIMITED: 'PLATFORM_USAGE_LIMITED',
  PLATFORM_AUTH_FAILED: 'PLATFORM_AUTH_FAILED',
  PLATFORM_TIMEOUT: 'PLATFORM_TIMEOUT',
  PLATFORM_NETWORK: 'PLATFORM_NETWORK',
  PLATFORM_UPSTREAM: 'PLATFORM_UPSTREAM'
} as const;
export type AgentTaskErrorCode = (typeof AGENT_TASK_ERROR_CODES)[keyof typeof AGENT_TASK_ERROR_CODES];

/** 平台错误分类清单（仅 PLATFORM_USAGE_LIMITED 触发自动回退模型） */
export const AGENT_TASK_PLATFORM_ERROR_CODES = [
  AGENT_TASK_ERROR_CODES.PLATFORM_USAGE_LIMITED,
  AGENT_TASK_ERROR_CODES.PLATFORM_AUTH_FAILED,
  AGENT_TASK_ERROR_CODES.PLATFORM_TIMEOUT,
  AGENT_TASK_ERROR_CODES.PLATFORM_NETWORK,
  AGENT_TASK_ERROR_CODES.PLATFORM_UPSTREAM
] as const;
export type AgentTaskPlatformErrorCode = (typeof AGENT_TASK_PLATFORM_ERROR_CODES)[number];

/** 只有平台用量限制类错误允许触发模型回退（需求 §6.2） */
export function isPlatformUsageLimitedError(code: string): boolean {
  return code === AGENT_TASK_ERROR_CODES.PLATFORM_USAGE_LIMITED;
}

/**
 * 结构化错误摘要（写入消息 error / 事件 payload；不含平台或模型凭据）。
 * retry_after / upstream_status 为平台原始错误的可读摘要，不给前端透传令牌。
 */
export const agentTaskErrorSchema = z.object({
  code: z.string().min(1).max(64),
  message: z.string().min(1).max(500),
  channel: agentTaskChannelSchema.optional(),
  retry_after: z.number().int().nonnegative().optional(),
  upstream_status: z.number().int().optional()
});
export type AgentTaskError = z.infer<typeof agentTaskErrorSchema>;

// ───────────────────────────── 核心实体 ─────────────────────────────

/** 会话（对齐 database/agent-task-session.entity.ts 与 agent_task_sessions 表） */
export const agentTaskSessionSchema = z.object({
  id: uuid,
  author_id: uuid,
  work_id: uuid.nullable(),
  chapter_id: uuid.nullable(),
  scope: agentTaskScopeSchema,
  entry: agentTaskEntrySchema,
  agent_id: uuid,
  // 首次发送后写入；非空表示 Agent 已锁定，后续不能更换
  agent_locked_at: isoDateTime.nullable(),
  channel: agentTaskChannelSchema,
  channel_source: agentTaskChannelSourceSchema,
  // 平台会话标识（Coze conversation_id / Flowise sessionId 等）；模型通道下为空对象
  platform_session_ref: z.record(z.unknown()),
  // 可见可编辑的任务上下文快照；不改变原作品数据
  context: z.record(z.unknown()),
  status: agentTaskSessionStatusSchema,
  last_turn_no: z.number().int().nonnegative(),
  created_at: isoDateTime,
  updated_at: isoDateTime
});
export type AgentTaskSession = z.infer<typeof agentTaskSessionSchema>;

/** 消息（对齐 database/agent-task-message.entity.ts 与 agent_task_messages 表） */
export const agentTaskMessageSchema = z.object({
  id: uuid,
  session_id: uuid,
  turn_no: z.number().int().positive(),
  role: agentTaskMessageRoleSchema,
  content: z.string(),
  status: agentTaskMessageStatusSchema,
  // 本轮实际执行通道与 Agent；用户消息未执行时为 null
  channel: agentTaskChannelSchema.nullable(),
  agent_id: uuid.nullable(),
  // 模型通道生效的模型目录 ID；平台通道为空
  model_catalog_id: uuid.nullable(),
  error: agentTaskErrorSchema.nullable(),
  metadata: z.record(z.unknown()),
  created_at: isoDateTime,
  updated_at: isoDateTime
});
export type AgentTaskMessage = z.infer<typeof agentTaskMessageSchema>;

/** 候选（对齐 database/agent-task-candidate.entity.ts 与 agent_task_candidates 表） */
export const agentTaskCandidateSchema = z.object({
  id: uuid,
  session_id: uuid,
  source_message_id: uuid,
  mode: agentTaskCandidateModeSchema,
  kind: agentTaskCandidateKindSchema,
  scope: agentTaskScopeSchema,
  payload: z.record(z.unknown()),
  status: agentTaskCandidateStatusSchema,
  ai_task_id: uuid.nullable(),
  revision_set_id: uuid.nullable(),
  submission_ref: z.record(z.unknown()).nullable(),
  // 确认人与确认时间（需求 §7.3 可追溯）
  confirmed_by: uuid.nullable(),
  confirmed_at: isoDateTime.nullable(),
  created_at: isoDateTime,
  updated_at: isoDateTime
});
export type AgentTaskCandidate = z.infer<typeof agentTaskCandidateSchema>;

/** 事件（对齐 database/agent-task-event.entity.ts 与 agent_task_events 表） */
export const agentTaskEventSchema = z.object({
  id: uuid,
  session_id: uuid,
  // 会话内单调序号；唯一约束 (session_id, seq)，SSE after 游标据此续传
  seq: z.number().int().positive(),
  type: agentTaskPersistedEventTypeSchema,
  payload: z.record(z.unknown()),
  created_at: isoDateTime
});
export type AgentTaskEvent = z.infer<typeof agentTaskEventSchema>;

// ───────────────────────────── 请求 / 响应 ─────────────────────────────

/** POST /api/v1/agent-task-sessions：首次发送创建会话并提交首轮消息 */
export const createAgentTaskSessionRequestSchema = z
  .object({
    scope: agentTaskScopeSchema,
    entry: agentTaskEntrySchema,
    work_id: uuid.nullable().optional(),
    chapter_id: uuid.nullable().optional(),
    agent_id: uuid,
    context: z.record(z.unknown()).default({}),
    channel: agentTaskChannelSchema.default('platform'),
    message: z.string().trim().min(1).max(AGENT_TASK_MESSAGE_MAX_CHARS)
  })
  .strict();
export type CreateAgentTaskSessionRequest = z.infer<typeof createAgentTaskSessionRequestSchema>;

export const createAgentTaskSessionResponseSchema = z.object({
  session: agentTaskSessionSchema,
  messages: z.array(agentTaskMessageSchema)
});
export type CreateAgentTaskSessionResponse = z.infer<typeof createAgentTaskSessionResponseSchema>;

/** POST /api/v1/agent-task-sessions/:sessionId/messages：追加一轮用户消息并排队执行 */
export const appendAgentTaskMessageRequestSchema = z
  .object({
    content: z.string().trim().min(1).max(AGENT_TASK_MESSAGE_MAX_CHARS)
  })
  .strict();
export type AppendAgentTaskMessageRequest = z.infer<typeof appendAgentTaskMessageRequestSchema>;

export const appendAgentTaskMessageResponseSchema = z.object({
  messages: z.array(agentTaskMessageSchema)
});
export type AppendAgentTaskMessageResponse = z.infer<typeof appendAgentTaskMessageResponseSchema>;

/** PATCH /api/v1/agent-task-sessions/:sessionId/channel：手动切换通道，下一轮生效 */
export const switchAgentTaskChannelRequestSchema = z
  .object({
    channel: agentTaskChannelSchema
  })
  .strict();
export type SwitchAgentTaskChannelRequest = z.infer<typeof switchAgentTaskChannelRequestSchema>;

export const switchAgentTaskChannelResponseSchema = z.object({
  session: agentTaskSessionSchema
});
export type SwitchAgentTaskChannelResponse = z.infer<typeof switchAgentTaskChannelResponseSchema>;

/** PATCH /api/v1/agent-task-sessions/:sessionId/context：更新可见上下文快照 */
export const updateAgentTaskContextRequestSchema = z
  .object({
    context: z.record(z.unknown())
  })
  .strict();
export type UpdateAgentTaskContextRequest = z.infer<typeof updateAgentTaskContextRequestSchema>;

export const updateAgentTaskContextResponseSchema = z.object({
  session: agentTaskSessionSchema
});
export type UpdateAgentTaskContextResponse = z.infer<typeof updateAgentTaskContextResponseSchema>;

/** POST /api/v1/agent-task-sessions/:sessionId/candidates：生成候选 */
export const generateAgentTaskCandidateRequestSchema = z
  .object({
    message_id: uuid,
    mode: agentTaskCandidateModeSchema
  })
  .strict();
export type GenerateAgentTaskCandidateRequest = z.infer<typeof generateAgentTaskCandidateRequestSchema>;

export const generateAgentTaskCandidateResponseSchema = z.object({
  candidate: agentTaskCandidateSchema
});
export type GenerateAgentTaskCandidateResponse = z.infer<typeof generateAgentTaskCandidateResponseSchema>;

export const confirmAgentTaskCandidateResponseSchema = z.object({
  candidate: agentTaskCandidateSchema
});
export type ConfirmAgentTaskCandidateResponse = z.infer<typeof confirmAgentTaskCandidateResponseSchema>;

/** GET /api/v1/agent-task-sessions：按作品/作用域/入口/状态列出会话（任务记录恢复） */
export const listAgentTaskSessionsQuerySchema = z.object({
  work_id: uuid.optional(),
  scope: agentTaskScopeSchema.optional(),
  entry: agentTaskEntrySchema.optional(),
  status: agentTaskSessionStatusSchema.optional(),
  page: z.coerce.number().int().positive().optional(),
  page_size: z.coerce.number().int().positive().max(100).optional()
});
export type ListAgentTaskSessionsQuery = z.infer<typeof listAgentTaskSessionsQuerySchema>;

export const listAgentTaskSessionsResponseSchema = z.object({
  sessions: z.array(agentTaskSessionSchema),
  total: z.number().int().nonnegative(),
  page: z.number().int().positive(),
  page_size: z.number().int().positive()
});
export type ListAgentTaskSessionsResponse = z.infer<typeof listAgentTaskSessionsResponseSchema>;

/** GET /api/v1/agent-task-sessions/:sessionId：会话、消息与候选 */
export const getAgentTaskSessionResponseSchema = z.object({
  session: agentTaskSessionSchema,
  messages: z.array(agentTaskMessageSchema),
  candidates: z.array(agentTaskCandidateSchema)
});
export type GetAgentTaskSessionResponse = z.infer<typeof getAgentTaskSessionResponseSchema>;

/** GET /api/v1/agent-task-sessions/:sessionId/events：按 after 游标补取事件（SSE 断线续传） */
export const listAgentTaskEventsQuerySchema = z.object({
  after: z.coerce.number().int().nonnegative().optional()
});
export type ListAgentTaskEventsQuery = z.infer<typeof listAgentTaskEventsQuerySchema>;

export const listAgentTaskEventsResponseSchema = z.object({
  events: z.array(agentTaskEventSchema)
});
export type ListAgentTaskEventsResponse = z.infer<typeof listAgentTaskEventsResponseSchema>;

// ───────────────────────────── P2：候选载荷与专用任务草案 Schema ─────────────────────────────
// 生成任务候选载荷（adapter 转换结果；确认后写入既有 AI 任务/修订候选载体）
export const generationCandidatePayloadSchema = z
  .object({
    scope: z.enum(AGENT_TASK_GENERATION_SCOPES),
    content: z.string().trim().min(1),
    channel_at_generation: agentTaskChannelSchema,
    source_message_id: uuid,
    source_turn_no: z.number().int().positive(),
    // editor 选区候选：确认时据此生成 replace 步骤（不伪造选区则不携带）
    editor_selection: z
      .object({
        from: z.number().int().nonnegative(),
        to: z.number().int().nonnegative(),
        kind: z.enum(['insert', 'replace'])
      })
      .optional()
  })
  .passthrough();
export type GenerationCandidatePayload = z.infer<typeof generationCandidatePayloadSchema>;

// 专用任务草案：按 scope 注册，字段与既有执行器入参对齐；校验失败不创建可确认候选
export const agentRoleProfileDraftSchema = z
  .object({
    character_id: uuid,
    fields: z.array(z.enum(['identity', 'personality', 'experience'])).min(2).max(3),
    instruction: z.string().trim().min(1).max(500)
  })
  .strict();
export type AgentRoleProfileDraft = z.infer<typeof agentRoleProfileDraftSchema>;

export const agentWorkflowRunDraftSchema = z
  .object({
    workflow_id: uuid,
    parameters: z.record(z.unknown()).default({}),
    idempotency_key: z.string().trim().min(1).max(128).optional()
  })
  .strict();
export type AgentWorkflowRunDraft = z.infer<typeof agentWorkflowRunDraftSchema>;

export const agentCharacterMapDraftSchema = z
  .object({
    // 缺省时确认使用会话 work_id；两者都缺失则拒绝
    work_id: uuid.optional(),
    character_ids: z.array(uuid).max(100).optional(),
    instruction: z.string().trim().max(500).optional(),
    parameters: z.record(z.unknown()).default({})
  })
  .strict();
export type AgentCharacterMapDraft = z.infer<typeof agentCharacterMapDraftSchema>;

export const agentKnowledgeJobDraftSchema = z
  .object({
    job_kind: z.string().trim().min(1).max(64),
    library_scope: z.enum(['global', 'work']).default('work'),
    work_id: uuid.nullable().optional(),
    entry_id: uuid.nullable().optional(),
    entry_ids: z.array(uuid).max(100).optional(),
    instruction: z.string().trim().max(1000).optional(),
    idempotency_key: z.string().trim().min(1).max(128).optional()
  })
  .strict()
  .superRefine((value, ctx) => {
    if (value.library_scope === 'work' && !value.work_id) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: '作品级知识库 Job 需要 work_id',
        path: ['work_id']
      });
    }
  });
export type AgentKnowledgeJobDraft = z.infer<typeof agentKnowledgeJobDraftSchema>;

export const AGENT_SPECIALIZED_DRAFT_SCHEMAS = {
  role_profile: agentRoleProfileDraftSchema,
  workflow_run: agentWorkflowRunDraftSchema,
  character_map: agentCharacterMapDraftSchema,
  knowledge_job: agentKnowledgeJobDraftSchema
} as const;

export type AgentSpecializedDraftScope = keyof typeof AGENT_SPECIALIZED_DRAFT_SCHEMAS;

export function getSpecializedDraftSchema(scope: AgentTaskScope) {
  return (AGENT_SPECIALIZED_DRAFT_SCHEMAS as Record<string, z.ZodTypeAny>)[scope] ?? null;
}

// 专用任务候选载荷：草案本体 + 生成通道与「原专用任务未执行」标记
export const specializedDraftCandidatePayloadSchema = z
  .object({
    draft: z.record(z.unknown()),
    channel_at_generation: agentTaskChannelSchema,
    not_executed: z.boolean().default(false),
    not_executed_code: z.literal(AGENT_TASK_ERROR_CODES.SPECIALIZED_NOT_EXECUTED).optional()
  })
  .strict();
export type SpecializedDraftCandidatePayload = z.infer<typeof specializedDraftCandidatePayloadSchema>;
