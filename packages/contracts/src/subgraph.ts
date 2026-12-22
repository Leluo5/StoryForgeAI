import { z } from 'zod';

// M3c-7 T01 子图注入契约（技术方案 §3–§7；任务规划 T01）
// 覆盖：任务类型、预算四档、请求、节点/边、meta、结果与任务上下文快照。
// 只定义形状、上限与预算解析；种子选择/扩展/打分/渲染在 apps/api/src/character/subgraph/（T02+）。

const id = z.string().uuid();

// ───────────────────────────── 任务类型与预算 ─────────────────────────────

/** 四种任务类型（需求澄清 §三） */
export const SUBGRAPH_TASK_TYPES = ['scene_write', 'roleplay', 'plot_derive', 'duet'] as const;
export const subgraphTaskTypeSchema = z.enum(SUBGRAPH_TASK_TYPES);
export type SubgraphTaskType = z.infer<typeof subgraphTaskTypeSchema>;

/** 预算四档（技术方案 §6.1）：扮演 300 / 对峙 400 / 正文 600 / 推衍 800 */
export const SUBGRAPH_BUDGETS = [300, 400, 600, 800] as const;
export const subgraphBudgetSchema = z.union([
  z.literal(300),
  z.literal(400),
  z.literal(600),
  z.literal(800)
]);
export type SubgraphBudget = z.infer<typeof subgraphBudgetSchema>;

/** 按任务类型的默认预算（技术方案 §6.1） */
export const SUBGRAPH_DEFAULT_BUDGET: Record<SubgraphTaskType, SubgraphBudget> = {
  roleplay: 300,
  duet: 400,
  scene_write: 600,
  plot_derive: 800
};

/** 节点与边上限（技术方案 §4.1/§5）：maxNodes 8 / maxEdges 12 */
export const SUBGRAPH_MAX_NODES = 8;
export const SUBGRAPH_MAX_EDGES = 12;

/** 阵营切片（策略 D）单次请求可指定的阵营名上限（D-9：复用 characters.faction，零迁移） */
export const SUBGRAPH_FACTION_NAME_LIMIT = 3;

/**
 * 推荐「加入生成」extras 单项上限（卷 F 第五部 §二「注入上限 3 条」，与 GenerationExtras 的
 * RECOMMEND_EXTRAS_MAX 同值；此处独立声明避免 contracts 内部循环引用）。
 */
export const SUBGRAPH_EXTRA_LIMIT = 3;

/**
 * 阵营名列表（策略 D 种子来源）：作品域标记，去空白、去重、非空，最多 3 个。
 * 缺省空数组 = 不启用策略 D，A/B/C/E 行为不变；非空即显式优先于任务类型映射。
 */
const subgraphFactionNamesSchema = z
  .array(z.string().trim().min(1).max(80))
  .max(SUBGRAPH_FACTION_NAME_LIMIT)
  .transform((names) => [...new Set(names)])
  .default([]);

/**
 * 推荐「加入生成」extras（卷 F 第五部）：角色 id / 知识条目 id，均属作品域。
 * 缺省空数组 = 不启用 extras，A/B/C/D/E 与原种子行为完全不变；去重保序（首次出现优先）。
 */
export const subgraphExtraIdsSchema = z
  .array(id)
  .max(SUBGRAPH_EXTRA_LIMIT)
  .transform((ids) => [...new Set(ids)])
  .default([]);

/** 任务上下文快照版本（技术方案 §7.2）：input_summary.subgraph.version */
export const SUBGRAPH_CONTEXT_VERSION = 1;

/**
 * 预算解析：请求显式档位优先，缺省按任务类型默认（技术方案 §6.1）。
 * 范围 300–800 由 subgraphBudgetSchema 在入口拦截，此处不再夹取。
 */
export function resolveSubgraphBudget(
  taskType: SubgraphTaskType,
  requested?: SubgraphBudget | null
): SubgraphBudget {
  return requested ?? SUBGRAPH_DEFAULT_BUDGET[taskType];
}

// ───────────────────────────── 标签过滤 ─────────────────────────────

/** 标签过滤模式（设计：图谱子图的标签过滤设计 §三） */
export const SUBGRAPH_TAG_MODES = ['none', 'any', 'all', 'boost_only'] as const;
export const subgraphTagModeSchema = z.enum(SUBGRAPH_TAG_MODES);
export type SubgraphTagMode = z.infer<typeof subgraphTagModeSchema>;

/** 标签 boost 默认分与标签数上限（设计 §3.2：boostScore 默认 50） */
export const SUBGRAPH_TAG_BOOST_DEFAULT = 50;
export const SUBGRAPH_TAG_LIMIT = 20;

/**
 * 标签过滤请求（设计 §3.2 TagFilterSpec，字段转 snake_case 与其余契约一致）。
 * - tags 与 context_tags 合并去重为 effectiveTags
 * - mode 缺省：tags 空 → none，非空 → boost_only（注入路径软加权，不删节点）
 * - protect_hard_neighbors 仅在 any/all 硬过滤时生效，默认 true（种子豁免见设计 §3.1）
 */
export const subgraphTagFilterSchema = z
  .object({
    tags: z.array(z.string().trim().min(1).max(40)).max(SUBGRAPH_TAG_LIMIT).default([]),
    context_tags: z.array(z.string().trim().min(1).max(40)).max(SUBGRAPH_TAG_LIMIT).default([]),
    mode: subgraphTagModeSchema.optional(),
    protect_hard_neighbors: z.boolean().default(true),
    boost_score: z.number().int().min(0).max(200).default(SUBGRAPH_TAG_BOOST_DEFAULT)
  })
  .strict();
export type SubgraphTagFilter = z.infer<typeof subgraphTagFilterSchema>;
export type SubgraphTagFilterInput = z.input<typeof subgraphTagFilterSchema>;

// ───────────────────────────── 请求 ─────────────────────────────

/**
 * 子图构建/预览请求（技术方案 §7.1）。
 * 无种子不报错：服务层返回空子图 + meta.reasons=['no_seed']，生成继续（D07）。
 */
export const subgraphRequestSchema = z
  .object({
    task_type: subgraphTaskTypeSchema,
    focus_character_ids: z.array(id).max(SUBGRAPH_MAX_NODES).default([]),
    // 场景节点上限按单次请求约束，避免超大 payload；实际入图仍受 maxNodes 截断
    scene_node_ids: z.array(id).max(50).default([]),
    budget: subgraphBudgetSchema.optional(),
    two_hop: z.boolean().default(false),
    // 阵营切片（策略 D）：非空即走 D，显式优先于任务类型映射；空数组不改变 A/B/C/E
    faction_names: subgraphFactionNamesSchema,
    // 推荐「加入生成」extras：焦点角色作为后置附加种子，知识条目交给 ContextPort 注入参考素材
    extra_focus_ids: subgraphExtraIdsSchema,
    extra_entry_ids: subgraphExtraIdsSchema,
    // 标签过滤：缺省即不启用（mode=none），不写默认对象以保持请求形状稳定
    tag_filter: subgraphTagFilterSchema.optional()
  })
  .strict();
export type SubgraphRequest = z.infer<typeof subgraphRequestSchema>;
/** 调用侧入参：数组与 two_hop 有默认值，可省略 */
export type SubgraphRequestInput = z.input<typeof subgraphRequestSchema>;

// ───────────────────────────── 节点与边 ─────────────────────────────

/** 关系类型优先级（技术方案 §5；归一类型码见关系类型归一规则表 §3） */
export const subgraphRelationPrioritySchema = z.enum(['P0', 'P1', 'P2', 'P3']);
export type SubgraphRelationPriority = z.infer<typeof subgraphRelationPrioritySchema>;

/**
 * 子图节点：只读展示字段，渲染器只使用这里已有的值，不编造（D12）。
 * profile_missing=true 表示作品与全局都没有可用档案，渲染为「name（未建档）」。
 */
export const subgraphNodeSchema = z
  .object({
    character_id: id,
    name: z.string().trim().min(1).max(60),
    identity: z.string().trim().max(80).nullable(),
    personality: z.string().max(2000),
    speech_style: z.string().max(20_000).nullable(),
    tags: z.array(z.string().trim().min(1).max(40)).max(20),
    is_seed: z.boolean(),
    profile_missing: z.boolean()
  })
  .strict();
export type SubgraphNode = z.infer<typeof subgraphNodeSchema>;

/**
 * 子图边：relation_type 为归一类型码（family/mentor/romance/enemy/ally/faction/other），
 * priority 决定 1 跳扩展资格与打分量级（P0/P1 才做 1 跳，§4.1）。
 */
export const subgraphEdgeSchema = z
  .object({
    id,
    source_id: id,
    target_id: id,
    relation_type: z.string().trim().min(1).max(40),
    label: z.string().trim().min(1).max(40),
    reverse_label: z.string().trim().max(40).nullable(),
    priority: subgraphRelationPrioritySchema,
    directed: z.boolean(),
    score: z.number().int()
  })
  .strict();
export type SubgraphEdge = z.infer<typeof subgraphEdgeSchema>;

// ───────────────────────────── meta ─────────────────────────────

/** 空结果与降级原因（技术方案 §8） */
export const subgraphReasonSchema = z.enum(['no_seed', 'budget_exceeded', 'source_error']);
export type SubgraphReason = z.infer<typeof subgraphReasonSchema>;

/** 标签命中（软加权，不删节点；技术方案 §4.3） */
export const subgraphTagHitSchema = z
  .object({
    character_id: id,
    tags: z.array(z.string().trim().min(1).max(40)).max(20)
  })
  .strict();
export type SubgraphTagHit = z.infer<typeof subgraphTagHitSchema>;

/** 构建策略：E 为默认混合，A/B/C 为降级/特例，D 为阵营切片（技术方案 §4.2、D-9） */
export const subgraphStrategySchema = z.enum(['A', 'B', 'C', 'D', 'E']);
export type SubgraphStrategy = z.infer<typeof subgraphStrategySchema>;

/**
 * 子图 meta：回答「用了哪些种子/边、为什么截断」（D09/D10/D13）。
 * - seed_ids：本次种子；为空即 no_seed
 * - used：渲染后字符数（中文 1 字、英文 1 字符，§6.2）
 * - merged_edges：同对节点多边合并后被丢弃的边 id（§4.1）
 * - unresolved_targets / missing_relations：悬空或缺失的关系，不猜 id（§2.2/§8）
 */
export const subgraphMetaSchema = z
  .object({
    task_type: subgraphTaskTypeSchema,
    strategy: subgraphStrategySchema,
    seed_ids: z.array(id).max(SUBGRAPH_MAX_NODES),
    node_count: z.number().int().nonnegative(),
    edge_count: z.number().int().nonnegative(),
    budget: subgraphBudgetSchema,
    used: z.number().int().nonnegative(),
    truncated: z.boolean(),
    degraded: z.boolean(),
    reasons: z.array(subgraphReasonSchema).max(3),
    tag_hits: z.array(subgraphTagHitSchema).max(SUBGRAPH_MAX_NODES),
    /** 实际采纳为种子的 extras 焦点（缺失/跨作品/被 maxNodes 截掉的留在请求里但不在此） */
    extra_focus_ids: z.array(id).max(SUBGRAPH_MAX_NODES),
    /** 原样转交 ContextPort 的 extras 条目（子图不判条目可见性，由知识注入如实裁剪） */
    extra_entry_ids: z.array(id).max(SUBGRAPH_EXTRA_LIMIT),
    merged_edges: z.array(id).max(SUBGRAPH_MAX_EDGES),
    missing_relations: z.array(id).max(SUBGRAPH_MAX_EDGES),
    unresolved_targets: z.array(z.string().trim().min(1).max(60)).max(SUBGRAPH_MAX_EDGES)
  })
  .strict();
export type SubgraphMeta = z.infer<typeof subgraphMetaSchema>;

/** 构建结果 = 预览响应（技术方案 §7.1）与注入源（§7.2 共用同一份数据） */
export const subgraphResultSchema = z
  .object({
    nodes: z.array(subgraphNodeSchema).max(SUBGRAPH_MAX_NODES),
    edges: z.array(subgraphEdgeSchema).max(SUBGRAPH_MAX_EDGES),
    rendered: z.string(),
    meta: subgraphMetaSchema
  })
  .strict();
export type SubgraphResult = z.infer<typeof subgraphResultSchema>;
export const subgraphPreviewResponseSchema = subgraphResultSchema;
export type SubgraphPreviewResponse = SubgraphResult;

// ───────────────────────────── 任务上下文快照 ─────────────────────────────

/**
 * ai_tasks.input_summary.subgraph（技术方案 §7.2）：复用 jsonb，不新增 context 列。
 * 编排层直接取 rendered 填 {{relation_subgraph}}，不重复构建。
 */
export const subgraphContextSchema = z
  .object({
    version: z.literal(SUBGRAPH_CONTEXT_VERSION),
    rendered: z.string(),
    node_ids: z.array(id).max(SUBGRAPH_MAX_NODES),
    edge_ids: z.array(id).max(SUBGRAPH_MAX_EDGES),
    seed_ids: z.array(id).max(SUBGRAPH_MAX_NODES),
    budget: subgraphBudgetSchema,
    used: z.number().int().nonnegative(),
    degraded: z.boolean(),
    reasons: z.array(subgraphReasonSchema).max(3)
  })
  .strict();
export type SubgraphContext = z.infer<typeof subgraphContextSchema>;
