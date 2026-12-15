import { z } from 'zod';

// M3c-6 T05/T06 读者信息差地图契约（设计见 docs/01-产品与设计/读者信息差地图设计.md §4.1/§4.2/§5.1/§6.2）
// 覆盖：事件类型 / 知识状态枚举、事实响应形状、事件 / 矩阵 / 地图 schema、体检 schema。
// 只定义形状与取值区间；状态推导、体检规则（F-01–F-05）实现、路由顺序在 apps/api 侧。

const id = z.string().uuid();
const timestamp = z.string().datetime();

// ───────────────────────────── 枚举 ─────────────────────────────

/** 知情事件类型：读者获知 / 角色获知 / 角色遗忘 / 角色误信 / 角色使用（设计 §4.2） */
export const PLOT_FACT_EVENT_TYPES = [
  'reader_learn',
  'character_learn',
  'character_forget',
  'character_false_belief',
  'character_use'
] as const;
export const plotFactEventTypeSchema = z.enum(PLOT_FACT_EVENT_TYPES);
export type PlotFactEventType = z.infer<typeof plotFactEventTypeSchema>;

/** 知识状态：不知道 / 知道 / 误信。由事件按章节顺序推导，不单独存状态列（设计 §三/§4.3） */
export const PLOT_FACT_KNOWLEDGE_STATES = ['unaware', 'knows', 'false_belief'] as const;
export const plotFactKnowledgeStateSchema = z.enum(PLOT_FACT_KNOWLEDGE_STATES);
export type PlotFactKnowledgeState = z.infer<typeof plotFactKnowledgeStateSchema>;

/** 事实状态：启用 / 已归档（设计 §4.1） */
export const PLOT_FACT_STATUSES = ['active', 'archived'] as const;
export const plotFactStatusSchema = z.enum(PLOT_FACT_STATUSES);
export type PlotFactStatus = z.infer<typeof plotFactStatusSchema>;

/** 单作品 active 事实上限（设计 §4.1 / §6.3），服务层事务内校验，并发下也只允许 50 条 */
export const PLOT_FACT_LIMIT = 50;

// ───────────────────────────── 响应 ─────────────────────────────

/**
 * 事实记录（读路径响应形状，字段与设计 §4.1 完全一致）。
 * planned_reveal_chapter_id 可为空（开放问题 3：不强制计划揭示章节）。
 */
export const plotFactSchema = z
  .object({
    id,
    title: z.string().max(100),
    summary: z.string().max(500),
    planned_reveal_chapter_id: id.nullable(),
    status: plotFactStatusSchema,
    created_at: timestamp,
    updated_at: timestamp
  })
  .strict();
export type PlotFact = z.infer<typeof plotFactSchema>;

/**
 * 知情事件（读路径响应形状，字段与设计 §4.2 完全一致）。
 * character_id：reader_learn 为 null，其余事件为角色 id（CHECK 在迁移 DDL 中）。
 */
export const plotFactEventSchema = z
  .object({
    id,
    fact_id: id,
    chapter_id: id,
    character_id: id.nullable(),
    event_type: plotFactEventTypeSchema,
    note: z.string().max(200),
    created_at: timestamp
  })
  .strict();
export type PlotFactEvent = z.infer<typeof plotFactEventSchema>;

// ───────────────────────────── 请求 ─────────────────────────────

/**
 * 新建事实请求（POST /works/:workId/plot-facts）。
 * 上限由服务层校验（事务内 count，并发下也只允许 50 条）；status 固定 active，不接受传入。
 */
export const plotFactCreateRequestSchema = z
  .object({
    title: z.string().max(100),
    summary: z.string().max(500).optional(),
    planned_reveal_chapter_id: id.optional()
  })
  .strict()
  .refine((value) => value.title.trim().length > 0, {
    message: '标题不能为空'
  });
export type PlotFactCreateRequest = z.infer<typeof plotFactCreateRequestSchema>;

/**
 * 修改事实请求（PATCH .../plot-facts/:factId）。
 * 字段全部可选，至少一项；status 仅允许 active/archived（归档由服务层校验 409）。
 */
export const plotFactPatchRequestSchema = z
  .object({
    title: z.string().max(100).optional(),
    summary: z.string().max(500).optional(),
    planned_reveal_chapter_id: id.nullable().optional(),
    status: plotFactStatusSchema.optional()
  })
  .strict()
  .refine((value) => Object.keys(value).length > 0, {
    message: '至少修改一项'
  });
export type PlotFactPatchRequest = z.infer<typeof plotFactPatchRequestSchema>;

/**
 * 追加事件请求（POST .../plot-facts/:factId/events）。
 * reader_learn 时 character_id 必为 null（互斥约束），其余事件必填角色 id。
 */
export const plotFactEventCreateRequestSchema = z
  .object({
    chapter_id: id,
    character_id: id.nullable().optional(),
    event_type: plotFactEventTypeSchema,
    note: z.string().max(200).optional()
  })
  .strict()
  .refine(
    (value) =>
      (value.event_type === 'reader_learn' && value.character_id == null) ||
      (value.event_type !== 'reader_learn' && value.character_id != null),
    {
      message: 'reader_learn 不携带角色，其余事件必须携带角色'
    }
  );
export type PlotFactEventCreateRequest = z.infer<typeof plotFactEventCreateRequestSchema>;

// ───────────────────────────── 矩阵 ─────────────────────────────

/** 矩阵中的角色知情项：角色 id、名字、知识状态（设计 §5.1 矩阵 schema） */
export const plotFactMatrixCharacterSchema = z
  .object({
    character_id: id,
    name: z.string().min(1),
    state: plotFactKnowledgeStateSchema
  })
  .strict();
export type PlotFactMatrixCharacter = z.infer<typeof plotFactMatrixCharacterSchema>;

/**
 * 知情矩阵（GET /works/:workId/plot-facts/matrix?chapter_id=）。
 * 按目标章节截断事件返回读者与角色的状态；默认只列有事件的角色，可切换「显示全部」（设计 §4.3）。
 */
export const plotFactMatrixSchema = z
  .object({
    fact_id: id,
    chapter_id: id,
    reader_knows: z.boolean(),
    characters: z.array(plotFactMatrixCharacterSchema)
  })
  .strict();
export type PlotFactMatrix = z.infer<typeof plotFactMatrixSchema>;

/**
 * 知情矩阵列表（GET /works/:workId/plot-facts/matrix?chapter_id=）。
 * 作品级：按目标章节截断，返回该作品每条事实的矩阵（含已归档，设计 §4.3）。
 */
export const plotFactMatrixListSchema = z.array(plotFactMatrixSchema);
export type PlotFactMatrixList = z.infer<typeof plotFactMatrixListSchema>;

// ───────────────────────────── 地图 ─────────────────────────────

/**
 * 地图数据（GET /works/:workId/plot-facts/overview）。
 * 读者获知章、知情角色 id 列表、问题标记（F-01–F-05 code，设计 §5.1 地图 schema / §6.2）。
 */
export const plotFactOverviewSchema = z
  .object({
    fact_id: id,
    reader_learn_chapter_id: id.nullable(),
    known_character_ids: z.array(id),
    issue_codes: z.array(z.string().min(1))
  })
  .strict();
export type PlotFactOverview = z.infer<typeof plotFactOverviewSchema>;

/**
 * 地图数据列表（GET /works/:workId/plot-facts/overview，设计 §5.1 地图 schema）。
 * 作品级：每条事实一行地图数据（含已归档）；issue_codes 取自体检 F-01–F-05。
 */
export const plotFactOverviewListSchema = z.array(plotFactOverviewSchema);
export type PlotFactOverviewList = z.infer<typeof plotFactOverviewListSchema>;

// ───────────────────────────── 列表查询 ─────────────────────────────

/**
 * 事实列表查询（GET /works/:workId/plot-facts）。
 * status / q 均为可选过滤；不传返回全部（默认含 active，归档需显式 status=archived，设计 §7.1）。
 */
export const plotFactListQuerySchema = z
  .object({
    status: plotFactStatusSchema.optional(),
    q: z.string().max(100).optional()
  })
  .strict();
export type PlotFactListQuery = z.infer<typeof plotFactListQuerySchema>;

/** 矩阵查询（GET .../plot-facts/matrix）：chapter_id 必填（设计 §5.2 接口表） */
export const plotFactMatrixQuerySchema = z
  .object({
    chapter_id: id
  })
  .strict();
export type PlotFactMatrixQuery = z.infer<typeof plotFactMatrixQuerySchema>;

/**
 * 本章事件查询（GET .../plot-facts/events?chapter_id=）。
 * 编辑器「本章信息差」侧栏用（设计 §7.3）：一次取回本章全部事实事件，
 * 避免按事实逐条拉取事件（事实上限 50，逐条会产生 N+1）。chapter_id 必填。
 */
export const plotFactEventChapterQuerySchema = z
  .object({
    chapter_id: id
  })
  .strict();
export type PlotFactEventChapterQuery = z.infer<typeof plotFactEventChapterQuerySchema>;

// ───────────────────────────── 体检 ─────────────────────────────

/** 体检严重度：error / warning / info（与钩子体检同构，设计 §6.2） */
export const PLOT_FACT_CHECKUP_SEVERITIES = ['error', 'warning', 'info'] as const;
export const plotFactCheckupSeveritySchema = z.enum(PLOT_FACT_CHECKUP_SEVERITIES);
export type PlotFactCheckupSeverity = z.infer<typeof plotFactCheckupSeveritySchema>;

/**
 * 体检问题（GET /works/:workId/plot-facts/checkup，设计 §6.2）。
 * - code：F-01–F-05
 * - knowledge_state：F-01 区分「未知 / 误信」（unaware / false_belief），其余为 null
 * - chapter_id：F-01 事件所在章 / F-02 计划揭示章 / F-05 角色未知章；缺章序事件为 null
 */
export const plotFactCheckupIssueSchema = z
  .object({
    code: z.string().min(1),
    severity: plotFactCheckupSeveritySchema,
    fact_id: id,
    chapter_id: id.nullable(),
    character_id: id.nullable(),
    knowledge_state: plotFactKnowledgeStateSchema.nullable(),
    message: z.string().min(1)
  })
  .strict();
export type PlotFactCheckupIssue = z.infer<typeof plotFactCheckupIssueSchema>;

/** 体检汇总：问题总数与各级别计数（与钩子体检同构） */
export const plotFactCheckupSummarySchema = z
  .object({
    total: z.number().int().min(0),
    errors: z.number().int().min(0),
    warnings: z.number().int().min(0),
    infos: z.number().int().min(0)
  })
  .strict();
export type PlotFactCheckupSummary = z.infer<typeof plotFactCheckupSummarySchema>;

/**
 * 信息差体检响应（GET /works/:workId/plot-facts/checkup）。
 * issues 按事实、章序升序；缺章序事件只报 F-05，不参与 F-01 / F-02 跨章判断（设计 §6.2）。
 */
export const plotFactCheckupResponseSchema = z
  .object({
    issues: z.array(plotFactCheckupIssueSchema),
    summary: plotFactCheckupSummarySchema
  })
  .strict();
export type PlotFactCheckupResponse = z.infer<typeof plotFactCheckupResponseSchema>;

/** 体检查询（GET .../plot-facts/checkup）：fact_id 可选，不传查全部（设计 §5.2） */
export const plotFactCheckupQuerySchema = z
  .object({
    fact_id: id.optional()
  })
  .strict();
export type PlotFactCheckupQuery = z.infer<typeof plotFactCheckupQuerySchema>;
