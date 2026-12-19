import { z } from 'zod';

// W25a F3 §2.10 一致性检查：产品入口 P0、首版规则集 P1（6 条确定性规则）。
// 口径（产品已确认）：
//   - 入口两处（工作台「体检」与剧情面板）共用同一页面，端点不设开关门禁；
//   - 6 条规则全做，按规则分批灰度 → 检查请求可传 rules 子集，run 记录规则版本；
//   - ignored 计数单独按作品统计（consistency_ignore_stats），不随 run 清理。
//
// W1–W4 遗留缺口契约口径方案 v1.0（2026-12-20 拍板）§二–§四：
//   - #1 契约追加 4 条角色称呼规则码（5c 上收服务端），CONSISTENCY_RULE_VERSION 升 v2；
//     新规则**不参与服务端默认执行**，必须请求显式传 rules（旧客户端 z.enum 严格校验不会收到新码）；
//   - #2 finding 追加段落定位三字段（可空默认 null），旧客户端 z.object 自动忽略；
//   - #3 追加忽略状态读写 schema（停用 + 保留计数），键去 offset。

const id = z.string().uuid();
const timestamp = z.string().datetime();
const fingerprint = z.string().length(64);

/** W25a 剧情六条（服务端默认执行集合） */
export const CONSISTENCY_DEFAULT_RULE_CODES = [
  'foreshadow_overdue',
  'relation_interval_overlap',
  'anchor_invalid',
  'node_without_anchor',
  'chapter_empty',
  'link_cycle'
] as const;

/** 5c 角色称呼四条（灰度规则，须显式请求 + 服务端开关放行） */
export const CONSISTENCY_CHARACTER_RULE_CODES = [
  'character_alias_mixed',
  'character_archived_appearance',
  'character_alias_ambiguous',
  'character_alias_unregistered'
] as const;

export const CONSISTENCY_RULE_CODES = [
  ...CONSISTENCY_DEFAULT_RULE_CODES,
  ...CONSISTENCY_CHARACTER_RULE_CODES
] as const;
/** v1 = W25a 六条；v2 = 追加角色称呼四条与 finding 定位字段 */
export const CONSISTENCY_RULE_VERSION = 'v2';
/** 每作品保留最近 50 次 / 90 天（设计 §4.3） */
export const CONSISTENCY_RUN_MAX = 50;
export const CONSISTENCY_RUN_RETENTION_DAYS = 90;
export const CONSISTENCY_IGNORE_REASON_MAX = 200;

export const consistencyRuleCodeSchema = z.enum(CONSISTENCY_RULE_CODES);
export type ConsistencyRuleCode = z.infer<typeof consistencyRuleCodeSchema>;

export const CONSISTENCY_RULE_LABEL: Record<ConsistencyRuleCode, string> = {
  foreshadow_overdue: '伏笔逾期',
  relation_interval_overlap: '关系区间重叠',
  anchor_invalid: '锚点失效',
  node_without_anchor: '节点无锚点',
  chapter_empty: '章节为空',
  link_cycle: '线性边成环',
  character_alias_mixed: '称呼混用',
  character_archived_appearance: '归档角色出场',
  character_alias_ambiguous: '同名歧义',
  character_alias_unregistered: '疑似未登记称呼'
};

export const CONSISTENCY_RULE_SEVERITY: Record<ConsistencyRuleCode, 'P0' | 'P1' | 'P2'> = {
  foreshadow_overdue: 'P1',
  relation_interval_overlap: 'P0',
  anchor_invalid: 'P1',
  node_without_anchor: 'P2',
  chapter_empty: 'P2',
  link_cycle: 'P1',
  character_alias_mixed: 'P2',
  character_archived_appearance: 'P1',
  character_alias_ambiguous: 'P1',
  character_alias_unregistered: 'P2'
};

export const consistencySeveritySchema = z.enum(['P0', 'P1', 'P2']);
export const consistencyFindingStatusSchema = z.enum(['open', 'ignored', 'fixed']);

export const consistencyRunSummarySchema = z.object({
  total: z.number().int().nonnegative(),
  by_rule: z.record(z.string(), z.number().int().nonnegative()),
  duration_ms: z.number().int().nonnegative()
});
export type ConsistencyRunSummary = z.infer<typeof consistencyRunSummarySchema>;

export const consistencyRunSchema = z.object({
  id,
  work_id: id,
  scope: z.enum(['work', 'chapter', 'node']),
  /** 本次实际执行的规则（分批灰度依据） */
  rules: z.array(consistencyRuleCodeSchema),
  rule_version: z.string().max(16),
  status: z.enum(['running', 'succeeded', 'failed']),
  summary: consistencyRunSummarySchema,
  created_by: id,
  created_at: timestamp,
  finished_at: timestamp.nullable()
});
export type ConsistencyRun = z.infer<typeof consistencyRunSchema>;

export const consistencyJumpSchema = z.object({
  tab: z.enum(['write', 'plot']),
  chapter_id: id.nullable(),
  node_id: id.nullable()
});
export type ConsistencyJump = z.infer<typeof consistencyJumpSchema>;

export const consistencyFindingSchema = z.object({
  id,
  run_id: id,
  rule_code: consistencyRuleCodeSchema,
  severity: consistencySeveritySchema,
  entity_type: z.string().max(24),
  /** 角色称呼规则可无对应角色（同名歧义 / 未登记称呼），故可空 */
  entity_id: id.nullable().default(null),
  chapter_id: id.nullable(),
  /** 段落定位（#2）：非正文对象类规则留 null；旧客户端 z.object 自动忽略 */
  paragraph_pid: z.string().max(64).nullable().default(null),
  offset: z.number().int().nonnegative().nullable().default(null),
  length: z.number().int().nonnegative().nullable().default(null),
  message: z.string().max(500),
  suggestion: z.string().max(500),
  status: consistencyFindingStatusSchema,
  fingerprint,
  /** 该作品同一规则同一对象的累计忽略次数（跨 run 保留） */
  ignore_count: z.number().int().nonnegative(),
  /** #3：命中作品级忽略状态时为 true，由前端折叠「已忽略 N 条」（列表语义不变） */
  suppressed: z.boolean().default(false),
  created_at: timestamp,
  jump: consistencyJumpSchema
});
export type ConsistencyFinding = z.infer<typeof consistencyFindingSchema>;

export const consistencyCheckRequestSchema = z
  .object({
    scope: z.enum(['work', 'chapter', 'node']).optional().default('work'),
    chapter_id: id.optional(),
    /** 分批灰度：只跑指定规则；缺省仅 W25a 六条（角色称呼四条须显式传） */
    rules: z.array(consistencyRuleCodeSchema).min(1).max(CONSISTENCY_RULE_CODES.length).optional()
  })
  .refine((value) => value.scope !== 'chapter' || Boolean(value.chapter_id), {
    message: '按章检查必须提供 chapter_id',
    path: ['chapter_id']
  });
export type ConsistencyCheckRequest = z.infer<typeof consistencyCheckRequestSchema>;

export const consistencyCheckResponseSchema = z.object({
  run: consistencyRunSchema,
  findings: z.array(consistencyFindingSchema)
});
export type ConsistencyCheckResponse = z.infer<typeof consistencyCheckResponseSchema>;

export const consistencyRunListQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(CONSISTENCY_RUN_MAX).optional()
});
export type ConsistencyRunListQuery = z.infer<typeof consistencyRunListQuerySchema>;

export const consistencyRunListResponseSchema = z.object({
  runs: z.array(consistencyRunSchema)
});
export type ConsistencyRunListResponse = z.infer<typeof consistencyRunListResponseSchema>;

export const consistencyFindingsQuerySchema = z.object({
  status: consistencyFindingStatusSchema.optional()
});
export type ConsistencyFindingsQuery = z.infer<typeof consistencyFindingsQuerySchema>;

export const consistencyFindingsResponseSchema = z.object({
  findings: z.array(consistencyFindingSchema)
});
export type ConsistencyFindingsResponse = z.infer<typeof consistencyFindingsResponseSchema>;

export const consistencyFindingPatchRequestSchema = z
  .object({
    status: z.enum(['ignored', 'fixed']),
    ignore_reason: z.string().trim().max(CONSISTENCY_IGNORE_REASON_MAX).optional()
  })
  .refine((value) => value.status !== 'ignored' || Boolean(value.ignore_reason), {
    message: '忽略必须填写原因',
    path: ['ignore_reason']
  });
export type ConsistencyFindingPatchRequest = z.infer<typeof consistencyFindingPatchRequestSchema>;

export const consistencyIgnoreStatSchema = z.object({
  rule_code: consistencyRuleCodeSchema,
  fingerprint: z.string().length(64),
  ignore_count: z.number().int().nonnegative(),
  last_ignored_at: timestamp
});
export type ConsistencyIgnoreStat = z.infer<typeof consistencyIgnoreStatSchema>;

export const consistencyIgnoreStatsResponseSchema = z.object({
  stats: z.array(consistencyIgnoreStatSchema)
});
export type ConsistencyIgnoreStatsResponse = z.infer<typeof consistencyIgnoreStatsResponseSchema>;

// ─────────────────── #3 忽略状态（consistency_ignores，跨 run 抑制） ───────────────────
// 语义（§四 4.3）：停用 + 保留计数。状态与 consistency_ignore_stats 分离：
//   - ignored：该指纹跨 run 抑制，findings 仍返回但带 suppressed=true；
//   - resolved：保留记录但不再抑制（可再次置 ignored）。
// 键去 offset：#2 落地后为 rule + chapter + paragraph_pid + match；对象类规则沿用原指纹。

export const consistencyIgnoreStatusSchema = z.enum(['ignored', 'resolved']);
export type ConsistencyIgnoreStatus = z.infer<typeof consistencyIgnoreStatusSchema>;

export const consistencyIgnoreSchema = z.object({
  work_id: id,
  rule_code: consistencyRuleCodeSchema,
  fingerprint,
  reason: z.string().max(CONSISTENCY_IGNORE_REASON_MAX),
  status: consistencyIgnoreStatusSchema,
  /** 写入者；历史回填为 null */
  updated_by: id.nullable(),
  created_at: timestamp,
  updated_at: timestamp
});
export type ConsistencyIgnore = z.infer<typeof consistencyIgnoreSchema>;

export const consistencyIgnoreListResponseSchema = z.object({
  ignores: z.array(consistencyIgnoreSchema)
});
export type ConsistencyIgnoreListResponse = z.infer<typeof consistencyIgnoreListResponseSchema>;

/** PUT 按指纹幂等 upsert；置 ignored 必须带原因 */
export const consistencyIgnorePutRequestSchema = z.object({
  rule_code: consistencyRuleCodeSchema,
  fingerprint: z.string().regex(/^[0-9a-f]{64}$/),
  reason: z.string().trim().min(1).max(CONSISTENCY_IGNORE_REASON_MAX),
  status: consistencyIgnoreStatusSchema.optional().default('ignored')
});
export type ConsistencyIgnorePutRequest = z.infer<typeof consistencyIgnorePutRequestSchema>;

export const consistencyIgnoreResponseSchema = z.object({
  ignore: consistencyIgnoreSchema
});
export type ConsistencyIgnoreResponse = z.infer<typeof consistencyIgnoreResponseSchema>;

export const consistencyIgnoreDeleteResponseSchema = z.object({
  fingerprint,
  removed: z.boolean()
});
export type ConsistencyIgnoreDeleteResponse = z.infer<typeof consistencyIgnoreDeleteResponseSchema>;
