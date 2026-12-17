import { z } from 'zod';

// W25a F3 §2.10 一致性检查：产品入口 P0、首版规则集 P1（6 条确定性规则）。
// 口径（产品已确认）：
//   - 入口两处（工作台「体检」与剧情面板）共用同一页面，端点不设开关门禁；
//   - 6 条规则全做，按规则分批灰度 → 检查请求可传 rules 子集，run 记录规则版本；
//   - ignored 计数单独按作品统计（consistency_ignore_stats），不随 run 清理。

const id = z.string().uuid();
const timestamp = z.string().datetime();

export const CONSISTENCY_RULE_CODES = [
  'foreshadow_overdue',
  'relation_interval_overlap',
  'anchor_invalid',
  'node_without_anchor',
  'chapter_empty',
  'link_cycle'
] as const;
export const CONSISTENCY_RULE_VERSION = 'v1';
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
  link_cycle: '线性边成环'
};

export const CONSISTENCY_RULE_SEVERITY: Record<ConsistencyRuleCode, 'P0' | 'P1' | 'P2'> = {
  foreshadow_overdue: 'P1',
  relation_interval_overlap: 'P0',
  anchor_invalid: 'P1',
  node_without_anchor: 'P2',
  chapter_empty: 'P2',
  link_cycle: 'P1'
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
  entity_id: id,
  chapter_id: id.nullable(),
  message: z.string().max(500),
  suggestion: z.string().max(500),
  status: consistencyFindingStatusSchema,
  fingerprint: z.string().length(64),
  /** 该作品同一规则同一对象的累计忽略次数（跨 run 保留） */
  ignore_count: z.number().int().nonnegative(),
  created_at: timestamp,
  jump: consistencyJumpSchema
});
export type ConsistencyFinding = z.infer<typeof consistencyFindingSchema>;

export const consistencyCheckRequestSchema = z
  .object({
    scope: z.enum(['work', 'chapter', 'node']).optional().default('work'),
    chapter_id: id.optional(),
    /** 分批灰度：只跑指定规则；缺省六条全跑 */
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
