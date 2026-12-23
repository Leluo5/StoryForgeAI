import { z } from 'zod';
import { characterStatusSchema } from './character';

// M3c-1 剧情契约：剧情树 / 节点 / 关联 / 分组 / 推衍 / 自动建树
// 字段对齐 database/plot-*.entity.ts、derivation-*.entity.ts

const id = z.string().uuid();
const timestamp = z.string().datetime();

// ───────────────────────────── 枚举 ─────────────────────────────

export const plotNodeOriginSchema = z.enum(['manual', 'derivation', 'outline', 'novel_text', 'import', 'template']);
export const plotLinkTypeSchema = z.enum(['linear', 'non_linear']);
// M3c-6 T10 因果链（因果链体检设计 §3.1/§3.2）：连线因果类型与节点因果角色。
// 与 linear / non_linear 正交；不标注（null）的连线不参与因果体检。
export const plotLinkCausalTypeSchema = z.enum(['cause', 'precondition', 'block']);
export const plotNodeCausalRoleSchema = z.enum(['none', 'cause', 'effect']);
export const plotGroupKindSchema = z.enum(['group', 'swimlane']);
export const plotTreeSourceSchema = z.enum(['manual', 'outline', 'novel_text', 'import']);
export const derivationStatusSchema = z.enum(['idle', 'running', 'paused', 'finished', 'failed']);
export const candidateStatusSchema = z.enum(['pending', 'confirmed', 'rejected']);
export const placementSchema = z.enum(['child', 'sibling']);
export const plotGenerationSourceSchema = z.enum(['outline', 'novel_text', 'template']);
export const plotGenerationStatusSchema = z.enum(['pending', 'succeeded', 'failed', 'committed', 'discarded']);

// W17 树可观测性（剧情强化设计 §四）：节点落笔状态四态 + 来源。
// derived_status 由 plot_node_text_anchors 推导，手改写 manual_status 并标记来源；
// 不新增第二套状态机，生效状态 = manual_status ?? derived_status。
export const PLOT_NODE_STATUSES = ['unwritten', 'writing', 'written', 'finalized'] as const;
export const plotNodeStatusSchema = z.enum(PLOT_NODE_STATUSES);
export const plotNodeStatusSourceSchema = z.enum(['derived', 'manual']);

export type PlotNodeStatus = z.infer<typeof plotNodeStatusSchema>;
export type PlotNodeStatusSource = z.infer<typeof plotNodeStatusSourceSchema>;
export type PlotNodeOrigin = z.infer<typeof plotNodeOriginSchema>;
export type PlotLinkType = z.infer<typeof plotLinkTypeSchema>;
export type PlotLinkCausalType = z.infer<typeof plotLinkCausalTypeSchema>;
export type PlotNodeCausalRole = z.infer<typeof plotNodeCausalRoleSchema>;
export type DerivationStatus = z.infer<typeof derivationStatusSchema>;
export type CandidateStatus = z.infer<typeof candidateStatusSchema>;
export type PlotGenerationStatus = z.infer<typeof plotGenerationStatusSchema>;

// ───────────────────────────── 基础 Schema ─────────────────────────────

// 画布逻辑坐标（整数像素，范围钳制）
export const plotPositionSchema = z.object({
  x: z.number().int().min(-1_000_000).max(1_000_000),
  y: z.number().int().min(-1_000_000).max(1_000_000)
});

// 节点受控属性：禁止任意 JSON 透传
// sync_room_origin：M4-T3 聊天室联动回写标记，格式 sync-room:<roomId>:<stepNo>
// 存 attributes 而非 origin 列，因 DB 层 origin 列为 varchar(16) 且带枚举 CHECK 约束
export const plotNodeAttributesSchema = z
  .object({
    time_point: z.string().trim().max(120).optional(),
    place: z.string().trim().max(120).optional(),
    status: z.string().trim().max(40).optional(),
    sync_room_origin: z.string().trim().max(200).optional(),
    // M3c-6 T10：节点因果角色（设计 §4.2，复用 attributes JSONB，不加列）；缺省按 none
    causal_role: plotNodeCausalRoleSchema.optional(),
    // M3c-6 T18：模板落树来源（节拍表落树设计 §4.2，复用 attributes JSONB，不加列）
    template_entry_id: z.string().uuid().optional(),
    beat_order: z.number().int().positive().optional()
  })
  .strict();

const title = z.string().trim().min(1).max(120);
const summary = z.string().trim().max(255);
const content = z.string().max(20_000);
const expectedVersion = z.number().int().nonnegative().optional();

// ───────────────────────────── 实体 ─────────────────────────────

export const plotTreeSchema = z.object({
  id,
  work_id: id,
  title,
  source: plotTreeSourceSchema,
  schema_version: z.number().int().positive(),
  version: z.number().int().positive(),
  created_at: timestamp,
  updated_at: timestamp
});

export const plotGroupSchema = z.object({
  id,
  tree_id: id,
  name: z.string().trim().min(1).max(80),
  kind: plotGroupKindSchema,
  order_index: z.number().int(),
  created_at: timestamp,
  updated_at: timestamp
});

export const plotNodeSchema = z.object({
  id,
  tree_id: id,
  parent_id: id.nullable(),
  sibling_order: z.number().int().nonnegative(),
  title,
  summary: summary.nullable(),
  content,
  attributes: plotNodeAttributesSchema,
  position: plotPositionSchema,
  group_id: id.nullable(),
  origin: plotNodeOriginSchema,
  // M3c-4 分支归属：为空即主线节点；旧响应缺此字段时按主线解析
  branch_id: id.nullable().optional(),
  // W17 树可观测性：落笔状态。旧响应/旧版本快照缺此四字段时按未落笔解析
  status: plotNodeStatusSchema.optional(),
  derived_status: plotNodeStatusSchema.optional(),
  manual_status: plotNodeStatusSchema.nullable().optional(),
  status_source: plotNodeStatusSourceSchema.optional(),
  created_at: timestamp,
  updated_at: timestamp
});

export const plotLinkSchema = z
  .object({
    id,
    tree_id: id,
    source_id: id,
    target_id: id,
    type: plotLinkTypeSchema,
    label: z.string().trim().max(255).nullable(),
    // M3c-6 T10：因果类型可空。用 optional() 而非 default()：default 会让 z.infer 输出变必填，
    // 破坏既有构造 PlotLink 的调用点；服务端 mapLink 始终回填 null 或枚举值（G-14）。
    causal_type: plotLinkCausalTypeSchema.nullable().optional(),
    created_at: timestamp
  })
  .refine((v) => v.source_id !== v.target_id, { message: '关联两端不能是同一节点', path: ['target_id'] });

// ───────────────────────────── 剧情节点归属（M3c-2 扩展） ─────────────────────────────

// 只读视图：只存归属关系，不复制节点内容
export const plotNodeOwnerSchema = z.object({
  node_id: id,
  character_id: id,
  is_exclusive: z.boolean(),
  character: z
    .object({
      id,
      name: z.string().trim().min(1).max(60),
      status: characterStatusSchema
    })
    .optional()
});

// 归档视图：因专属归属者全部归档而被隐藏的节点（仅用于展示，不回写 plot_nodes）
export const archivedOwnerNodeSchema = z.object({
  node_id: id,
  character_ids: z.array(id).min(1),
  position: plotPositionSchema
});

// 整组写入请求：≤10 且 character_id 不得重复；空数组表示清空 active 归属
export const setPlotNodeOwnersRequestSchema = z
  .object({
    owners: z
      .array(
        z.object({
          character_id: id,
          is_exclusive: z.boolean().default(false)
        })
      )
      .max(10)
  })
  .refine((value) => new Set(value.owners.map((owner) => owner.character_id)).size === value.owners.length, {
    message: '同一节点不能重复归属同一角色',
    path: ['owners']
  });

export const plotNodeOwnersResponseSchema = z.object({
  node_id: id,
  owners: z.array(plotNodeOwnerSchema)
});

// 查询串布尔值：兼容 "true"/"false"/"1"/"0"
const queryBoolean = (defaultValue: boolean) =>
  z.preprocess((value) => {
    if (typeof value === 'string') return value === 'true' || value === '1';
    return value;
  }, z.boolean().optional().default(defaultValue));

// ───────────────────────────── M3c-4 剧情增强（分支与版本 + 角色接入 + 正文锚点） ─────────────────────────────

// 变更类型：manual（手动保存）/ auto（回写确认、建树提交、导入）/ rollback（回滚）
export const plotChangeTypeSchema = z.enum(['manual', 'auto', 'rollback']);
export const plotAnchorStatusSchema = z.enum(['active', 'invalid']);
// W25b §2.11：段落缺失自动失效 / 手工解除；旧数据只有 paragraph_missing
export const plotAnchorReasonSchema = z.enum(['paragraph_missing', 'manual_detach']);
// W17 T08 节点到正文：锚点来源 manual（正文选区/节点详情手工关联）| draft（节点起草接受后回写）
export const plotAnchorSourceSchema = z.enum(['manual', 'draft']);
export const plotBranchScopeSchema = z.union([z.literal('main'), id]);

export type PlotChangeType = z.infer<typeof plotChangeTypeSchema>;
export type PlotAnchorStatus = z.infer<typeof plotAnchorStatusSchema>;
export type PlotAnchorReason = z.infer<typeof plotAnchorReasonSchema>;
export type PlotAnchorSource = z.infer<typeof plotAnchorSourceSchema>;
export type PlotBranchScope = z.infer<typeof plotBranchScopeSchema>;

// 分支：parent_branch_id 为空即一级分支；分支名允许重复，标识以 id 为准
export const plotBranchSchema = z.object({
  id,
  tree_id: id,
  parent_branch_id: id.nullable(),
  parent_node_id: id,
  name: z.string().trim().min(1).max(80),
  sort_order: z.number().int().nonnegative(),
  created_at: timestamp,
  updated_at: timestamp
});

// 挂载点快照：分支视图下返回只读信息，不复制整节点
export const plotMountNodeSchema = z.object({
  id,
  title: z.string().trim().min(1).max(120),
  branch_id: id.nullable().optional()
});

export const plotTreeQuerySchema = z.object({
  includeArchivedOwner: queryBoolean(false),
  // 读取作用域：main 为默认主线；uuid 为指定分支（属于其他树时服务层 404）
  branch: plotBranchScopeSchema.optional().default('main')
});

// 整树读取响应：无树时 tree 为 null，其余为空数组
export const plotTreeResponseSchema = z.object({
  tree: plotTreeSchema.nullable(),
  nodes: z.array(plotNodeSchema),
  links: z.array(plotLinkSchema),
  groups: z.array(plotGroupSchema),
  // M3c-2 新增可选字段：旧客户端忽略，nodes/links/groups 结构不变
  owners: z.array(plotNodeOwnerSchema).optional(),
  archived_owner_nodes: z.array(archivedOwnerNodeSchema).optional(),
  // M3c-4 分支：旧响应缺此字段时按主线（空数组 + main 作用域 + 无挂载点）语义
  // 用 optional() 而非 default()：Zod 的 default() 会让 z.infer 输出类型变必填，
  // 破坏「不改变既有响应字段」与既有调用点类型兼容；运行时默认值由服务层（T03）填充
  branches: z.array(plotBranchSchema).optional(),
  branch_scope: plotBranchScopeSchema.optional(),
  mount_node: plotMountNodeSchema.nullable().optional()
});

// ───────────────────────────── M3c-4 其余 Schema（版本 / 锚点 / diff / 请求） ─────────────────────────────

// 版本：不含 snapshot（列表与详情都不返回），diff_summary 为差异计数摘要
export const plotVersionSchema = z.object({
  id,
  tree_id: id,
  version_no: z.number().int().positive(),
  parent_version_no: z.number().int().positive().nullable(),
  restored_from_version_no: z.number().int().positive().nullable(),
  change_type: plotChangeTypeSchema,
  note: z.string().trim().max(200),
  diff_summary: z.record(z.unknown()),
  created_by: id,
  created_at: timestamp
});

// 版本差异：两版本快照对比结果
export const plotVersionDiffSchema = z.object({
  base_version_no: z.number().int().positive(),
  target_version_no: z.number().int().positive(),
  added_nodes: z.array(plotNodeSchema),
  removed_nodes: z.array(plotNodeSchema),
  modified_nodes: z.array(plotNodeSchema),
  added_links: z.array(plotLinkSchema),
  removed_links: z.array(plotLinkSchema),
  added_branches: z.array(plotBranchSchema),
  removed_branches: z.array(plotBranchSchema)
});

// 正文锚点：只存 paragraph_pid + excerpt 快照，正文零写入
export const plotTextAnchorSchema = z.object({
  id,
  node_id: id,
  chapter_id: id,
  paragraph_pid: z.string().trim().min(1).max(36),
  excerpt: z.string().max(120),
  status: plotAnchorStatusSchema,
  invalid_reason: plotAnchorReasonSchema.nullable(),
  // 旧响应缺源字段时按 manual 解析，不改变既有读取行为
  source: plotAnchorSourceSchema.default('manual'),
  created_at: timestamp
});

// 建分支：parent_node_id 必填，parent_branch_id 可空，name 1–80，sort_order 可选非负
export const createPlotBranchRequestSchema = z.object({
  parent_node_id: id,
  parent_branch_id: id.nullable().optional(),
  name: z.string().trim().min(1).max(80),
  sort_order: z.number().int().nonnegative().optional(),
  expected_version: expectedVersion
});

// 改分支：不可改挂载点；name / sort_order 可选
export const updatePlotBranchRequestSchema = z.object({
  name: z.string().trim().min(1).max(80).optional(),
  sort_order: z.number().int().nonnegative().optional(),
  expected_version: expectedVersion
});

// 批量排序（同父级）
export const reorderPlotBranchesRequestSchema = z.object({
  branches: z
    .array(
      z.object({
        branch_id: id,
        sort_order: z.number().int().nonnegative()
      })
    )
    .min(1)
    .max(200),
  expected_version: expectedVersion
});

// 建版本：note ≤ 200 可空；不接受客户端传 snapshot（服务端生成快照）
export const createPlotVersionRequestSchema = z.object({
  note: z.string().trim().max(200).optional()
});

// 回滚：confirm 必填 true；expected_version 可选（树结构乐观锁）
export const rollbackPlotVersionRequestSchema = z
  .object({
    confirm: z.boolean(),
    expected_version: expectedVersion
  })
  .refine((value) => value.confirm === true, {
    message: '回滚必须显式确认',
    path: ['confirm']
  });

// 版本对比：against 取 current 或版本号，默认 current
export const plotVersionDiffQuerySchema = z.object({
  against: z.string().trim().max(20).optional().default('current')
});

// 建锚点：chapter_id / paragraph_pid / excerpt ≤ 120；重复关联按幂等处理
export const createPlotTextAnchorRequestSchema = z.object({
  chapter_id: id,
  paragraph_pid: z.string().trim().min(1).max(36),
  excerpt: z.string().max(120).default('')
});

// 推衍会话角色接入（M3c-4 扩展）：character_refs ≤ 6 且去重；characters 仍 1–20；两者至少一项非空；合计 ≤ 20
export const derivationCharacterRefSchema = z.object({
  character_id: id,
  name: z.string().trim().min(1).max(60),
  source: z.enum(['text', 'roster'])
});

export type DerivationCharacterRef = z.infer<typeof derivationCharacterRefSchema>;

// ───────────────────────────── 剧情树请求 ─────────────────────────────
export const createPlotTreeRequestSchema = z.object({
  title: title.optional()
});

export const updatePlotTreeRequestSchema = z.object({
  title,
  expected_version: expectedVersion
});

export const plotNodeInputSchema = z.object({
  title,
  summary: summary.optional().nullable(),
  content: content.default(''),
  attributes: plotNodeAttributesSchema.default({}),
  position: plotPositionSchema.default({ x: 0, y: 0 }),
  parent_id: id.nullable().optional(),
  sibling_order: z.number().int().nonnegative().optional(),
  group_id: id.nullable().optional(),
  // M3c-4：创建时确定分支归属；为空即主线节点
  branch_id: id.nullable().optional(),
  origin: plotNodeOriginSchema.default('manual')
});

export const createPlotNodeRequestSchema = plotNodeInputSchema.extend({
  expected_version: expectedVersion
});

export const updatePlotNodeRequestSchema = z.object({
  title: title.optional(),
  summary: summary.nullable().optional(),
  content: content.optional(),
  attributes: plotNodeAttributesSchema.optional(),
  expected_version: expectedVersion
});

// ───────────────────── 聊天室双向联动（M4-T3） ─────────────────────

// 联动动作：push（树 → 房间上下文注入）/ pull（房间推衍步骤 → 回写剧情节点）
// 单独导出供 service 层二次判定，非法值抛 400（对齐旧端点「联动动作非法」语义）
export const syncRoomActionSchema = z.enum(['push', 'pull']);

// action 在契约层做格式校验（长度/非空），语义合法性由 service 层判定为 400
export const syncRoomSchema = z.object({
  action: z.string().trim().min(1).max(16),
  context_node_ids: z.array(id).min(1).max(200).optional(),
  parent_node_id: id.nullable().optional()
});

export const movePlotNodeRequestSchema = z.object({
  parent_id: id.nullable(),
  sibling_order: z.number().int().nonnegative().optional(),
  expected_version: expectedVersion
});

export const assignPlotNodeGroupRequestSchema = z.object({
  group_id: id.nullable(),
  expected_version: expectedVersion
});

// 批量坐标：拖拽与自动布局共用；节点不存在则忽略（幂等）
export const updatePlotPositionsRequestSchema = z.object({
  positions: z
    .array(
      z.object({
        node_id: id,
        x: plotPositionSchema.shape.x,
        y: plotPositionSchema.shape.y
      })
    )
    .min(1)
    .max(2000)
});

export const createPlotLinkRequestSchema = z
  .object({
    source_id: id,
    target_id: id,
    type: plotLinkTypeSchema,
    label: z.string().trim().max(255).optional().nullable(),
    // M3c-6 T10：可选因果类型；跨分支因果由服务层 409 拒绝（设计 §5.2）
    causal_type: plotLinkCausalTypeSchema.nullable().optional(),
    expected_version: expectedVersion
  })
  .refine((v) => v.source_id !== v.target_id, { message: '关联两端不能是同一节点', path: ['target_id'] });

// M3c-6 T10：修改连线因果类型或标签（设计 §5.1/§5.2 PATCH /links/:linkId）。
// 至少提交 causal_type 或 label 之一；causal_type 传 null 表示清除因果标注。
export const updatePlotLinkRequestSchema = z
  .object({
    causal_type: plotLinkCausalTypeSchema.nullable().optional(),
    label: z.string().trim().max(255).nullable().optional(),
    expected_version: expectedVersion
  })
  .refine((value) => value.causal_type !== undefined || value.label !== undefined, {
    message: '至少修改因果类型或标签'
  });

export const createPlotGroupRequestSchema = z.object({
  name: z.string().trim().min(1).max(80),
  kind: plotGroupKindSchema,
  order_index: z.number().int().nonnegative().optional(),
  expected_version: expectedVersion
});

export const updatePlotGroupRequestSchema = z.object({
  name: z.string().trim().min(1).max(80).optional(),
  order_index: z.number().int().nonnegative().optional(),
  expected_version: expectedVersion
});

// ───────────────────────────── 因果体检（M3c-6 T10） ─────────────────────────────

// 因果链体检设计 §5.1/§6.2：C-01–C-05，按分支分组返回。
export const PLOT_CAUSAL_CHECKUP_SEVERITIES = ['error', 'warning', 'info'] as const;
export const plotCausalCheckupSeveritySchema = z.enum(PLOT_CAUSAL_CHECKUP_SEVERITIES);
export type PlotCausalCheckupSeverity = z.infer<typeof plotCausalCheckupSeveritySchema>;

// 每条问题都带 node_id / link_id 供前端定位（§6.3）；inferred 表示落笔判定退回正文推断（§6.2）。
export const plotCausalIssueSchema = z
  .object({
    code: z.string().min(1),
    severity: plotCausalCheckupSeveritySchema,
    node_id: id.nullable(),
    link_id: id.nullable(),
    branch_id: id.nullable(),
    message: z.string().min(1),
    inferred: z.boolean().optional()
  })
  .strict();
export type PlotCausalIssue = z.infer<typeof plotCausalIssueSchema>;

export const plotCausalCheckupSummarySchema = z
  .object({
    total: z.number().int().min(0),
    errors: z.number().int().min(0),
    warnings: z.number().int().min(0),
    infos: z.number().int().min(0)
  })
  .strict();
export type PlotCausalCheckupSummary = z.infer<typeof plotCausalCheckupSummarySchema>;

// 按分支分组：branch_id 为 null 即主线（设计 §5.2「结果按分支分组」）。
export const plotCausalCheckupGroupSchema = z
  .object({
    branch_id: id.nullable(),
    issues: z.array(plotCausalIssueSchema),
    summary: plotCausalCheckupSummarySchema
  })
  .strict();
export type PlotCausalCheckupGroup = z.infer<typeof plotCausalCheckupGroupSchema>;

export const plotCausalCheckupResponseSchema = z
  .object({
    groups: z.array(plotCausalCheckupGroupSchema),
    summary: plotCausalCheckupSummarySchema
  })
  .strict();
export type PlotCausalCheckupResponse = z.infer<typeof plotCausalCheckupResponseSchema>;

// 体检查询：branch_id 为空覆盖主线与全部分支（设计 §5.2）
export const plotCausalCheckupQuerySchema = z
  .object({
    branch_id: id.optional()
  })
  .strict();
export type PlotCausalCheckupQuery = z.infer<typeof plotCausalCheckupQuerySchema>;

// ───────────────────────────── 导入 / 导出 ─────────────────────────────

export const IMPORT_SCHEMA_VERSION = 3;

const importNodeSchema = z.object({
  id: id.optional(),
  parent_id: id.nullable().optional(),
  sibling_order: z.number().int().nonnegative().default(0),
  title,
  summary: summary.nullable().optional(),
  content: content.default(''),
  attributes: plotNodeAttributesSchema.default({}),
  position: plotPositionSchema.default({ x: 0, y: 0 }),
  group_id: id.nullable().optional(),
  // M3c-4：所属分支；为空即主线节点
  branch_id: id.nullable().optional(),
  origin: plotNodeOriginSchema.default('import')
});

const importBranchSchema = z.object({
  id: id.optional(),
  parent_branch_id: id.nullable().optional(),
  parent_node_id: id,
  name: z.string().trim().min(1).max(80),
  sort_order: z.number().int().nonnegative().default(0)
});

const importLinkSchema = z
  .object({
    id: id.optional(),
    source_id: id,
    target_id: id,
    type: plotLinkTypeSchema,
    label: z.string().trim().max(255).nullable().optional(),
    // M3c-6 T10：v3 起保留因果类型；旧 v1/v2 文件缺省按 null
    causal_type: plotLinkCausalTypeSchema.nullable().optional()
  })
  .refine((v) => v.source_id !== v.target_id, { message: '关联两端不能是同一节点', path: ['target_id'] });

const importGroupSchema = z.object({
  id: id.optional(),
  name: z.string().trim().min(1).max(80),
  kind: plotGroupKindSchema,
  order_index: z.number().int().nonnegative().default(0)
});

// 导入接受 v1（仅主线）、v2（含分支）与 v3（含因果字段）；v1/v2 缺失因果字段按 null / none 处理
export const importPlotTreeRequestSchema = z.object({
  schema_version: z.union([z.literal(1), z.literal(2), z.literal(3)]),
  exported_at: timestamp.optional(),
  tree: z.object({ title }),
  nodes: z.array(importNodeSchema).min(1).max(2000),
  links: z.array(importLinkSchema).max(4000).default([]),
  groups: z.array(importGroupSchema).max(200).default([]),
  branches: z.array(importBranchSchema).max(200).default([])
});

export const exportPlotTreeSchema = z.object({
  schema_version: z.literal(IMPORT_SCHEMA_VERSION),
  exported_at: timestamp,
  tree: z.object({ title }),
  nodes: z.array(importNodeSchema),
  links: z.array(importLinkSchema),
  groups: z.array(importGroupSchema),
  branches: z.array(importBranchSchema)
});

// ───────────────────────────── 推衍 ─────────────────────────────

export const derivationCharacterSchema = z.object({
  name: z.string().trim().min(1).max(60),
  description: z.string().trim().max(200).default('')
});

export const derivationBranchSchema = z.object({
  id: z.string().trim().min(1).max(40),
  label: z.string().trim().min(1).max(120),
  description: z.string().trim().max(300).default('')
});

export const derivationEventSchema = z.object({
  title: z.string().trim().min(1).max(120),
  description: z.string().trim().max(500).default('')
});

// 建会话：characters 仍 1–20；character_refs 可选 ≤6 且去重；两者至少一项非空；合计 ≤ 20
// 兼容：旧请求只传 characters 时 character_refs 默认空数组
export const createDerivationSessionRequestSchema = z
  .object({
    start_node_id: id,
    place: z.string().trim().min(1).max(120),
    background: z.string().trim().min(1).max(4000),
    time_node: z.string().trim().max(120).optional().nullable(),
    premise_node_ids: z.array(id).max(50).default([]),
    related_node_ids: z.array(id).max(50).default([]),
    characters: z.array(derivationCharacterSchema).max(20).default([]),
    character_refs: z.array(derivationCharacterRefSchema).max(6).default([]),
    random_enabled: z.boolean().default(true),
    random_character_enabled: z.boolean().default(true)
  })
  .refine((value) => new Set(value.character_refs.map((ref) => ref.character_id)).size === value.character_refs.length, {
    message: '同一角色不能重复引用',
    path: ['character_refs']
  })
  .refine((value) => value.character_refs.length + value.characters.length >= 1, {
    message: '角色引用与文本录入至少一项非空',
    path: ['characters']
  })
  .refine((value) => value.character_refs.length + value.characters.length <= 20, {
    message: '角色引用与文本录入合计不超过 20',
    path: ['character_refs']
  });

export const updateDerivationSessionRequestSchema = z.object({
  place: z.string().trim().min(1).max(120).optional(),
  background: z.string().trim().min(1).max(4000).optional(),
  time_node: z.string().trim().max(120).nullable().optional(),
  premise_node_ids: z.array(id).max(50).optional(),
  related_node_ids: z.array(id).max(50).optional(),
  characters: z.array(derivationCharacterSchema).min(1).max(20).optional(),
  random_enabled: z.boolean().optional(),
  random_character_enabled: z.boolean().optional(),
  status: z.enum(['paused', 'finished']).optional()
});

export const derivationSessionSchema = z.object({
  id,
  work_id: id,
  tree_id: id,
  start_node_id: id,
  place: z.string(),
  background: z.string(),
  time_node: z.string().nullable(),
  premise_node_ids: z.array(id),
  related_node_ids: z.array(id),
  characters: z.array(derivationCharacterSchema),
  // M3c-4 角色接入：旧响应缺此字段时按空数组解析
  character_refs: z.array(derivationCharacterRefSchema).optional(),
  character_sources: z
    .array(z.object({ character_id: id.optional(), name: z.string().trim().min(1).max(60).optional(), source: z.enum(['text', 'roster']) }))
    .optional(),
  random_enabled: z.boolean(),
  random_character_enabled: z.boolean(),
  status: derivationStatusSchema,
  step_index: z.number().int().nonnegative(),
  created_at: timestamp,
  updated_at: timestamp
});

// 步骤生成结果（模型输出 → 落库），分支固定 2~4 个
export const derivationStepSchema = z.object({
  id,
  session_id: id,
  step_no: z.number().int().positive(),
  content,
  event: derivationEventSchema.nullable(),
  new_characters: z.array(derivationCharacterSchema),
  branches: z.array(derivationBranchSchema).min(2).max(4),
  chosen_branch_id: z.string().max(40).nullable(),
  task_id: id.nullable(),
  created_at: timestamp,
  updated_at: timestamp
});

export const updateDerivationStepRequestSchema = z.object({
  content: content.optional(),
  chosen_branch_id: z.string().trim().max(40).nullable().optional()
});

// 候选节点载荷：按步拆分时用 parent_index 形成链
export const plotDraftNodeSchema = z.object({
  title,
  summary: summary.nullable().optional(),
  content: content.default(''),
  parent_index: z.number().int().nonnegative().nullable().optional()
});

export const plotTreeDraftPayloadSchema = z.object({
  nodes: z.array(plotDraftNodeSchema).min(1).max(50)
});

export const createDerivationCandidateRequestSchema = z.object({
  split_by_step: z.boolean().default(false),
  placement: placementSchema,
  payload: plotTreeDraftPayloadSchema.optional()
});

export const derivationCandidateSchema = z.object({
  id,
  session_id: id,
  start_node_id: id,
  placement: placementSchema,
  payload: plotTreeDraftPayloadSchema,
  status: candidateStatusSchema,
  confirmed_node_id: id.nullable(),
  created_at: timestamp,
  confirmed_at: timestamp.nullable()
});

export const confirmDerivationCandidateRequestSchema = z.object({
  expected_version: expectedVersion
});

// ───────────────────────────── 分叉推衍（W17，剧情强化设计 §2.2） ─────────────────────────────
// 设计稿的 /plot/sessions/:id/forks 在实现里统一带 works/:workId 前缀（归属校验口径同推衍会话）。
// 设计稿 result_revision_id 由 result_* 快照字段承载：推衍结果不产生章节正文修订，版本只存结构。

export const PLOT_FORK_MAX_PER_STEP = 3;
export const PLOT_FORK_MAX_PER_SESSION = 12;
export const PLOT_FORK_LABELS = ['分叉 A', '分叉 B', '分叉 C'] as const;

export const plotForkStatusSchema = z.enum(['draft', 'running', 'ready', 'adopted', 'discarded']);

export const createPlotForksRequestSchema = z
  .object({
    parent_step_id: id,
    count: z.number().int().min(2).max(PLOT_FORK_MAX_PER_STEP).default(2),
    labels: z.array(z.string().trim().min(1).max(40)).max(PLOT_FORK_MAX_PER_STEP).optional()
  })
  .refine((value) => !value.labels || value.labels.length <= value.count, {
    message: '分叉标签数不能超过分叉数',
    path: ['labels']
  });

export const adoptPlotForkRequestSchema = z
  .object({
    target: z.enum(['tree', 'branch']).default('tree'),
    placement: placementSchema.default('child'),
    // 主树回写起点，缺省用会话起点；分支目标使用 branch_id，忽略该项
    start_node_id: id.optional(),
    branch_id: id.optional(),
    title: title.optional(),
    expected_version: expectedVersion
  })
  .refine((value) => value.target !== 'branch' || Boolean(value.branch_id), {
    message: '落到剧情分支时必须指定 branch_id',
    path: ['branch_id']
  });

export const plotDeriveForkSchema = z.object({
  id,
  session_id: id,
  parent_step_id: id,
  fork_index: z.number().int().min(1).max(PLOT_FORK_MAX_PER_STEP),
  fork_label: z.string().trim().min(1).max(40),
  status: plotForkStatusSchema,
  result_content: z.string().nullable(),
  result_event: derivationEventSchema.nullable(),
  result_new_characters: z.array(derivationCharacterSchema),
  result_branches: z.array(derivationBranchSchema),
  // 生成该分叉结果的 AI 任务（Token 成本在任务详情可见）
  result_task_id: id.nullable(),
  last_error: z.record(z.unknown()).nullable(),
  adopted_node_id: id.nullable(),
  adopted_branch_id: id.nullable(),
  adopted_at: timestamp.nullable(),
  created_at: timestamp,
  updated_at: timestamp
});

export const plotForkCompareResponseSchema = z.object({
  session_id: id,
  forks: z.array(plotDeriveForkSchema)
});

export const adoptPlotForkResponseSchema = z.object({
  fork: plotDeriveForkSchema,
  node_ids: z.array(id),
  version: z.number().int().nonnegative()
});

// ───────────────────────────── 自动建树（第二阶段） ─────────────────────────────

export const createPlotGenerationRequestSchema = z.discriminatedUnion('source', [
  z.object({
    source: z.literal('outline'),
    text: z.string().trim().min(10).max(20_000)
  }),
  z.object({
    source: z.literal('novel_text'),
    chapter_id: id
  })
]);

// W17 增量建树的章节区间快照：草稿与差异响应共用（chapter_ids 按章序升序）
export const PLOT_DIFF_MAX_RANGE_CHAPTERS = 20;

export const plotGenerationSourceRangeSchema = z.object({
  from_chapter_id: id,
  to_chapter_id: id,
  chapter_ids: z.array(id).min(1).max(PLOT_DIFF_MAX_RANGE_CHAPTERS)
});

export const plotGenerationDraftSchema = z.object({
  id,
  work_id: id,
  source: plotGenerationSourceSchema,
  input_text: z.string(),
  input_chapter_id: id.nullable(),
  status: plotGenerationStatusSchema,
  payload: plotTreeDraftPayloadSchema.nullable(),
  error: z.record(z.unknown()).nullable(),
  task_id: id.nullable(),
  // W17 增量建树：章节区间草稿才有，旧草稿缺省（可选，不改变既有响应结构）
  source_range: plotGenerationSourceRangeSchema.nullable().optional(),
  created_at: timestamp,
  updated_at: timestamp
});

export const updatePlotGenerationDraftRequestSchema = z.object({
  payload: plotTreeDraftPayloadSchema
});

// D-4=A（剧情规格闭环 T3.1）：草稿列表 GET /works/:workId/plot-tree/generations。
// 只读、按 created_at 倒序；分页沿用 ai-tasks / 修订集的 page + page_size 口径。
// 只回传实体既有字段 + payload 节点数，不回传 input_text / payload，避免列表载荷过大。
export const plotGenerationListQuerySchema = z.object({
  // 逗号分隔（如 pending,succeeded）；缺省 = 本路由下全部状态（含 committed / discarded）
  status: z
    .string()
    .min(1)
    .transform((value) =>
      value
        .split(',')
        .map((item) => item.trim())
        .filter((item) => item.length > 0)
    )
    .pipe(z.array(plotGenerationStatusSchema).min(1).max(plotGenerationStatusSchema.options.length))
    .optional(),
  page: z.coerce.number().int().positive().optional(),
  page_size: z.coerce.number().int().positive().max(100).optional()
});

export const plotGenerationDraftSummarySchema = z.object({
  id,
  work_id: id,
  source: plotGenerationSourceSchema,
  input_chapter_id: id.nullable(),
  // committed = 已采纳，discarded = 已丢弃；pending / failed 草稿尚未产出 payload
  status: plotGenerationStatusSchema,
  task_id: id.nullable(),
  node_count: z.number().int().nonnegative(),
  created_at: timestamp,
  updated_at: timestamp
});

export const plotGenerationListResponseSchema = z.object({
  drafts: z.array(plotGenerationDraftSummarySchema),
  total: z.number().int().nonnegative(),
  page: z.number().int().positive(),
  page_size: z.number().int().positive()
});

// ───────────────────────────── 模板落树（M3c-6 T18，节拍表落树设计 §4.1 / §5.1） ─────────────────────────────

export const PLOT_TEMPLATE_MAX_BEATS = 60;
export const PLOT_TEMPLATE_DRAFT_TTL_DAYS = 7;

export const plotTemplateDraftStatusSchema = z.enum(['pending', 'committed', 'discarded']);

export const plotTemplateTargetSchema = z.discriminatedUnion('mode', [
  z
    .object({
      mode: z.literal('branch'),
      root_node_id: id,
      branch_name: z.string().trim().min(1).max(120)
    })
    .strict(),
  z.object({ mode: z.literal('tree') }).strict()
]);

export const plotTemplateBeatSnapshotSchema = z
  .object({
    name: z.string().trim().min(1).max(120),
    order: z.number().int().positive(),
    description: z.string().max(4000),
    purpose: z.string().max(120).optional()
  })
  .strict();

export const plotTemplatePreviewNodeSchema = z
  .object({
    temp_id: z.string().min(1).max(40),
    title: z.string().trim().min(1).max(120),
    parent_temp_id: z.string().nullable(),
    summary: z.string().max(255)
  })
  .strict();

export const plotTemplateDraftPayloadSchema = z
  .object({
    template_entry_id: id,
    structure_name: z.string().trim().min(1).max(120),
    beats: z.array(plotTemplateBeatSnapshotSchema).min(1).max(PLOT_TEMPLATE_MAX_BEATS),
    target: plotTemplateTargetSchema,
    skipped_orders: z.array(z.number().int().positive()),
    preview: z.array(plotTemplatePreviewNodeSchema).min(1).max(PLOT_TEMPLATE_MAX_BEATS),
    // 提交结果：branch 模式有 branch_id，tree 模式为 null
    committed: z
      .object({
        branch_id: id.nullable(),
        node_ids: z.array(id),
        version: z.number().int().positive()
      })
      .strict()
      .optional()
  })
  .strict();

export const plotTemplatePreviewRequestSchema = z
  .object({
    entry_id: id,
    target: z.discriminatedUnion('mode', [
      z
        .object({
          mode: z.literal('branch'),
          root_node_id: id,
          branch_name: z.string().trim().min(1).max(120).optional()
        })
        .strict(),
      z.object({ mode: z.literal('tree') }).strict()
    ]),
    // 只应用这些 order；空表示全部。设计 §6.1 第 3 条
    beat_orders: z.array(z.number().int().positive()).max(PLOT_TEMPLATE_MAX_BEATS).optional()
  })
  .strict();

export const plotTemplateDraftSchema = z.object({
  id,
  work_id: id,
  source: z.literal('template'),
  input_text: z.string(),
  status: plotTemplateDraftStatusSchema,
  payload: plotTemplateDraftPayloadSchema,
  created_at: timestamp,
  updated_at: timestamp,
  // 创建时间 + 7 天；过期后读取与提交均 410（设计 §6.3）
  expires_at: timestamp
});

export const plotTemplateCommitResponseSchema = z.object({
  draft_id: id,
  branch_id: id.nullable(),
  node_ids: z.array(id),
  skipped_orders: z.array(z.number().int().positive()),
  version: z.number().int().positive()
});

export const commitPlotGenerationRequestSchema = z
  .object({
    mode: z.enum(['replace', 'append']),
    parent_node_id: id.nullable().optional(),
    confirm_overwrite: z.boolean().default(false)
  })
  .superRefine((value, ctx) => {
    if (value.mode === 'replace' && !value.confirm_overwrite) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: '覆盖现有剧情树必须显式确认',
        path: ['confirm_overwrite']
      });
    }
  });

// ───────────────────────────── 增量建树与差异合并（W17，剧情强化设计 §三） ─────────────────────────────
// 选章节区间重新解析，产出「新增 / 修改 / 待删」三类差异；默认只追加，修改与删除必须逐条勾选。
// 复用 plot_generate 草稿链路（source='novel_text'），草稿增加 diff_json 与 source_range。

export const PLOT_DIFF_SIMILARITY_THRESHOLD = 0.75;

export const plotGenerationDiffChangeSchema = z.enum(['added', 'modified', 'removed']);
export const plotGenerationMatchReasonSchema = z.enum(['title', 'chapter', 'similarity']);
export const plotGenerationMergeModeSchema = z.enum(['append_only', 'apply_selected']);
export const plotGenerationMergeActionSchema = z.enum(['add', 'update', 'delete']);
export const plotGenerationChangedFieldSchema = z.enum(['title', 'summary', 'content']);

export const createPlotGenerationDiffRequestSchema = z.object({
  from_chapter_id: id,
  to_chapter_id: id
});

export const plotGenerationDiffItemSchema = z.object({
  // 稳定差异项 id：add-<序号> / mod-<节点 id> / del-<节点 id>，合并时按它选择
  id: z.string().trim().min(1).max(64),
  change_type: plotGenerationDiffChangeSchema,
  title,
  summary: summary.nullable(),
  content,
  // 新增节点在本批新增中的父 item；null 表示按 parent_node_id 或树根挂载（只追加）
  parent_item_id: z.string().trim().min(1).max(64).nullable(),
  // 父节点已存在时的挂载点（父草稿节点命中既有节点且无需修改时使用）
  parent_node_id: id.nullable(),
  matched_node_id: id.nullable(),
  matched_title: z.string().trim().max(120).nullable(),
  match_reason: plotGenerationMatchReasonSchema.nullable(),
  // 0–1，标题精确命中记 1
  match_score: z.number().min(0).max(1).nullable(),
  changed_fields: z.array(plotGenerationChangedFieldSchema)
});

export const plotGenerationDiffSchema = z.object({
  draft_id: id,
  work_id: id,
  status: plotGenerationStatusSchema,
  source_range: plotGenerationSourceRangeSchema,
  added: z.array(plotGenerationDiffItemSchema),
  modified: z.array(plotGenerationDiffItemSchema),
  removed: z.array(plotGenerationDiffItemSchema),
  counts: z.object({
    added: z.number().int().nonnegative(),
    modified: z.number().int().nonnegative(),
    removed: z.number().int().nonnegative()
  })
});

export const plotGenerationMergeItemSchema = z.object({
  item_id: z.string().trim().min(1).max(64),
  action: plotGenerationMergeActionSchema,
  // 手工改挂：update / delete 的目标节点；缺省用差异项的 matched_node_id
  node_id: id.optional()
});

export const mergePlotGenerationDiffRequestSchema = z
  .object({
    // append_only：只追加新增项（items 为空表示全部新增）；apply_selected：逐条应用所选差异
    mode: plotGenerationMergeModeSchema.default('append_only'),
    items: z.array(plotGenerationMergeItemSchema).max(200).default([])
  })
  .superRefine((value, ctx) => {
    if (value.mode === 'apply_selected' && value.items.length === 0) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: '逐条应用必须至少选择一项差异', path: ['items'] });
    }
    if (value.mode === 'append_only' && value.items.some((item) => item.action !== 'add')) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: '只追加模式不支持修改或删除', path: ['items'] });
    }
    const ids = value.items.map((item) => item.item_id);
    if (new Set(ids).size !== ids.length) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: '同一差异项不能重复提交', path: ['items'] });
    }
  });

export const mergePlotGenerationDiffResponseSchema = z.object({
  draft_id: id,
  mode: plotGenerationMergeModeSchema,
  changed: z.boolean(),
  version: z.number().int().nonnegative(),
  // 合并前自动存版，合并后可一键撤销（复用 M3c-4 版本回滚）
  pre_merge_version: z.number().int().positive().nullable(),
  post_merge_version: z.number().int().positive().nullable(),
  added_node_ids: z.array(id),
  updated_node_ids: z.array(id),
  removed_node_ids: z.array(id),
  removed_anchors: z.number().int().nonnegative(),
  skipped_item_ids: z.array(z.string())
});

// ───────────────────────────── 树的可观测性（W17，剧情强化设计 §四） ─────────────────────────────
// 体检只读：不写数据、不进任务队列、不阻断保存；问题都给 node_id 供前端跳转。
// 500 节点以上按需计算并缓存 5 分钟，refresh=true 绕过缓存重新计算。

export const PLOT_HEALTH_CACHE_TTL_MS = 5 * 60 * 1000;
export const PLOT_HEALTH_CACHE_THRESHOLD = 500;

export const PLOT_HEALTH_ISSUE_TYPES = ['isolated_node', 'linear_broken', 'time_inversion', 'branch_unclosed'] as const;
export const plotHealthIssueTypeSchema = z.enum(PLOT_HEALTH_ISSUE_TYPES);
export const plotHealthSeveritySchema = z.enum(['error', 'warning', 'info']);

export type PlotHealthIssueType = z.infer<typeof plotHealthIssueTypeSchema>;
export type PlotHealthSeverity = z.infer<typeof plotHealthSeveritySchema>;

// id 为稳定标识（type + 定位键），前端用于忽略与去重；hint 为可读提示
export const plotHealthIssueSchema = z
  .object({
    id: z.string().trim().min(1).max(120),
    type: plotHealthIssueTypeSchema,
    severity: plotHealthSeveritySchema,
    node_id: id.nullable(),
    branch_id: id.nullable(),
    hint: z.string().trim().min(1).max(200)
  })
  .strict();
export type PlotHealthIssue = z.infer<typeof plotHealthIssueSchema>;

export const plotHealthSummarySchema = z
  .object({
    total: z.number().int().min(0),
    errors: z.number().int().min(0),
    warnings: z.number().int().min(0),
    infos: z.number().int().min(0)
  })
  .strict();
export type PlotHealthSummary = z.infer<typeof plotHealthSummarySchema>;

export const plotHealthQuerySchema = z
  .object({
    refresh: queryBoolean(false)
  })
  .strict();
export type PlotHealthQuery = z.infer<typeof plotHealthQuerySchema>;

export const plotWorkHealthResponseSchema = z
  .object({
    work_id: id,
    tree_id: id.nullable(),
    generated_at: timestamp,
    // 命中 5 分钟缓存时为 true（仅 ≥500 节点的工作启用缓存）
    cached: z.boolean(),
    issues: z.array(plotHealthIssueSchema),
    summary: plotHealthSummarySchema
  })
  .strict();
export type PlotWorkHealthResponse = z.infer<typeof plotWorkHealthResponseSchema>;

// 手改状态：status 传 null 表示清除手改、回到锚点推导
export const updatePlotNodeStatusRequestSchema = z
  .object({
    status: plotNodeStatusSchema.nullable(),
    expected_version: expectedVersion
  })
  .strict();
export type UpdatePlotNodeStatusRequest = z.infer<typeof updatePlotNodeStatusRequestSchema>;

export const plotNodeStatusViewSchema = z
  .object({
    node_id: id,
    status: plotNodeStatusSchema,
    derived_status: plotNodeStatusSchema,
    manual_status: plotNodeStatusSchema.nullable(),
    source: plotNodeStatusSourceSchema
  })
  .strict();
export type PlotNodeStatusView = z.infer<typeof plotNodeStatusViewSchema>;

export const updatePlotNodeStatusResponseSchema = z
  .object({
    status: plotNodeStatusViewSchema,
    node: plotNodeSchema,
    version: z.number().int().nonnegative()
  })
  .strict();
export type UpdatePlotNodeStatusResponse = z.infer<typeof updatePlotNodeStatusResponseSchema>;

// ───────────────────────────── 节点到正文（W17，剧情强化设计 §五） ─────────────────────────────

// 「起草本章」：按 scope='chapter' 创建 AI 任务，上下文带来源节点 / 前置节点 / 归属角色；
// 结果只进修订集（不直接写正文），作者接受后服务端按接受后的段落建立锚点（source='draft'）。
// 默认工具复用既有 continue（不新增工具种子），章节链路与手工修订不受影响。
export const PLOT_NODE_DRAFT_DEFAULT_TOOL = 'continue';
export const PLOT_NODE_DRAFT_CONTEXT_VERSION = 1;
// 上下文条数上限：前置节点最多回溯 20 个祖先，归属角色最多 20 个，避免任务上下文膨胀
export const PLOT_NODE_DRAFT_MAX_PRECEDING = 20;
export const PLOT_NODE_DRAFT_MAX_CHARACTERS = 20;

export const createPlotNodeDraftRequestSchema = z
  .object({
    chapter_id: id,
    tool: z.string().trim().min(1).max(40).default(PLOT_NODE_DRAFT_DEFAULT_TOOL),
    // 幂等键可选：缺省由服务端按 节点 + 章节 + 章节基准版本 派生，同版本重复提交返回同一任务
    idempotency_key: z.string().trim().min(1).max(128).optional()
  })
  .strict();
export type CreatePlotNodeDraftRequest = z.infer<typeof createPlotNodeDraftRequestSchema>;

// 上下文快照增量（可选）：渲染 <PLOT_NODE_CONTEXT> 所需的前置节点标题/概要与归属角色名/一句话。
// 旧任务没有这两个字段时不渲染该块，提示词回落原有 <INPUT_DATA> 行为。
export const plotNodeDraftPrecedingSnapshotSchema = z
  .object({
    node_id: id,
    title: z.string().max(120),
    summary: z.string().max(255).nullable()
  })
  .strict();
export type PlotNodeDraftPrecedingSnapshot = z.infer<typeof plotNodeDraftPrecedingSnapshotSchema>;

export const plotNodeDraftCharacterSnapshotSchema = z
  .object({
    character_id: id,
    name: z.string().max(120),
    one_line: z.string().max(255)
  })
  .strict();
export type PlotNodeDraftCharacterSnapshot = z.infer<typeof plotNodeDraftCharacterSnapshotSchema>;

// 任务上下文快照（落 ai_tasks.input_summary，结果映射与接受回写据此校验来源节点）
export const plotNodeDraftContextSchema = z
  .object({
    version: z.number().int().positive(),
    node_id: id,
    node_title: z.string().max(120),
    node_summary: z.string().max(255).nullable(),
    preceding_node_ids: z.array(id).max(PLOT_NODE_DRAFT_MAX_PRECEDING),
    character_ids: z.array(id).max(PLOT_NODE_DRAFT_MAX_CHARACTERS),
    // W17 T08 增量（可选，向后兼容）：节点正文摘要来源、前置节点快照、归属角色快照
    node_content: z.string().max(2000).optional(),
    preceding: z.array(plotNodeDraftPrecedingSnapshotSchema).max(PLOT_NODE_DRAFT_MAX_PRECEDING).optional(),
    characters: z.array(plotNodeDraftCharacterSnapshotSchema).max(PLOT_NODE_DRAFT_MAX_CHARACTERS).optional()
  })
  .strict();
export type PlotNodeDraftContext = z.infer<typeof plotNodeDraftContextSchema>;

export const plotNodeDraftSchema = z
  .object({
    task_id: id,
    node_id: id,
    chapter_id: id,
    base_version: z.number().int().nonnegative(),
    revision_set_id: id.nullable(),
    created: z.boolean(),
    context: plotNodeDraftContextSchema
  })
  .strict();
export type PlotNodeDraft = z.infer<typeof plotNodeDraftSchema>;

// 接受：可选指定段落 pid；缺省由服务端取「本次接受后新增的首个段落」回写锚点
export const acceptPlotNodeDraftRequestSchema = z
  .object({
    paragraph_pid: z.string().trim().min(1).max(36).optional()
  })
  .strict();
export type AcceptPlotNodeDraftRequest = z.infer<typeof acceptPlotNodeDraftRequestSchema>;

export const plotDraftAnchorSkipReasonSchema = z.enum(['no_paragraph', 'paragraph_missing']);

export const plotNodeDraftAcceptResponseSchema = z
  .object({
    task_id: id,
    node_id: id,
    revision_set_id: id,
    chapter_version: z.number().int().nonnegative(),
    accepted_operations: z.number().int().nonnegative(),
    anchor: plotTextAnchorSchema.nullable(),
    anchor_created: z.boolean(),
    anchor_skipped_reason: plotDraftAnchorSkipReasonSchema.nullable()
  })
  .strict();
export type PlotNodeDraftAcceptResponse = z.infer<typeof plotNodeDraftAcceptResponseSchema>;

// ───────────────────────────── 类型导出 ─────────────────────────────

export type PlotTree = z.infer<typeof plotTreeSchema>;
export type PlotNode = z.infer<typeof plotNodeSchema>;
export type PlotLink = z.infer<typeof plotLinkSchema>;
export type PlotGroup = z.infer<typeof plotGroupSchema>;
export type PlotTreeResponse = z.infer<typeof plotTreeResponseSchema>;
export type PlotNodeOwner = z.infer<typeof plotNodeOwnerSchema>;
export type ArchivedOwnerNode = z.infer<typeof archivedOwnerNodeSchema>;
export type PlotNodeAttributes = z.infer<typeof plotNodeAttributesSchema>;
export type PlotDraftNode = z.infer<typeof plotDraftNodeSchema>;
export type PlotTreeDraftPayload = z.infer<typeof plotTreeDraftPayloadSchema>;
export type DerivationCharacter = z.infer<typeof derivationCharacterSchema>;
export type DerivationBranch = z.infer<typeof derivationBranchSchema>;
export type DerivationSession = z.infer<typeof derivationSessionSchema>;
export type DerivationStep = z.infer<typeof derivationStepSchema>;
export type DerivationCandidate = z.infer<typeof derivationCandidateSchema>;
export type PlotForkStatus = z.infer<typeof plotForkStatusSchema>;
export type PlotDeriveFork = z.infer<typeof plotDeriveForkSchema>;
export type CreatePlotForksRequest = z.infer<typeof createPlotForksRequestSchema>;
export type AdoptPlotForkRequest = z.infer<typeof adoptPlotForkRequestSchema>;
export type PlotForkCompareResponse = z.infer<typeof plotForkCompareResponseSchema>;
export type AdoptPlotForkResponse = z.infer<typeof adoptPlotForkResponseSchema>;
export type PlotGenerationSource = z.infer<typeof plotGenerationSourceSchema>;
export type PlotGenerationDraft = z.infer<typeof plotGenerationDraftSchema>;
export type PlotGenerationDraftSummary = z.infer<typeof plotGenerationDraftSummarySchema>;
export type PlotGenerationListQuery = z.infer<typeof plotGenerationListQuerySchema>;
export type PlotGenerationListResponse = z.infer<typeof plotGenerationListResponseSchema>;
export type PlotGenerationSourceRange = z.infer<typeof plotGenerationSourceRangeSchema>;
export type PlotGenerationDiffChange = z.infer<typeof plotGenerationDiffChangeSchema>;
export type PlotGenerationMatchReason = z.infer<typeof plotGenerationMatchReasonSchema>;
export type PlotGenerationDiffItem = z.infer<typeof plotGenerationDiffItemSchema>;
export type PlotGenerationDiff = z.infer<typeof plotGenerationDiffSchema>;
export type CreatePlotGenerationDiffRequest = z.infer<typeof createPlotGenerationDiffRequestSchema>;
export type PlotGenerationMergeMode = z.infer<typeof plotGenerationMergeModeSchema>;
export type PlotGenerationMergeItem = z.infer<typeof plotGenerationMergeItemSchema>;
export type MergePlotGenerationDiffRequest = z.infer<typeof mergePlotGenerationDiffRequestSchema>;
export type MergePlotGenerationDiffResponse = z.infer<typeof mergePlotGenerationDiffResponseSchema>;
export type PlotTemplateTarget = z.infer<typeof plotTemplateTargetSchema>;
export type PlotTemplateBeatSnapshot = z.infer<typeof plotTemplateBeatSnapshotSchema>;
export type PlotTemplatePreviewNode = z.infer<typeof plotTemplatePreviewNodeSchema>;
export type PlotTemplateDraftPayload = z.infer<typeof plotTemplateDraftPayloadSchema>;
export type PlotTemplatePreviewRequest = z.infer<typeof plotTemplatePreviewRequestSchema>;
export type PlotTemplateDraft = z.infer<typeof plotTemplateDraftSchema>;
export type PlotTemplateCommitResponse = z.infer<typeof plotTemplateCommitResponseSchema>;
export type SyncRoomAction = z.infer<typeof syncRoomActionSchema>;
export type SyncRoomInput = z.input<typeof syncRoomSchema>;
export type PlotBranch = z.infer<typeof plotBranchSchema>;
export type PlotMountNode = z.infer<typeof plotMountNodeSchema>;
export type PlotVersion = z.infer<typeof plotVersionSchema>;
export type PlotVersionDiff = z.infer<typeof plotVersionDiffSchema>;
export type PlotTextAnchor = z.infer<typeof plotTextAnchorSchema>;
export type CreatePlotBranchInput = z.input<typeof createPlotBranchRequestSchema>;
export type UpdatePlotBranchInput = z.input<typeof updatePlotBranchRequestSchema>;
export type RollbackPlotVersionInput = z.input<typeof rollbackPlotVersionRequestSchema>;
export type CreatePlotTextAnchorInput = z.input<typeof createPlotTextAnchorRequestSchema>;
export type PlotVersionDiffQuery = z.infer<typeof plotVersionDiffQuerySchema>;
export type UpdatePlotLinkInput = z.input<typeof updatePlotLinkRequestSchema>;
