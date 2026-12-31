// 运行态开关治理契约（技术方案 v1.0 §三–§五，2026-12-20 拍板）。
// 单一真源：runtime_flags.flag_key 使用后端 env 键名（大写蛇形）；仅当某能力前后端都有开关时
// 才登记 webFlag 映射。纯前端 flag 标 web-only（走本机 localStorage，服务端不下发）。
// 本文件只放「名字、形状、不变量」，不读 process.env、不依赖 apps/*。
import { z } from 'zod';

// ───────────────────────────── 枚举 ─────────────────────────────

export const RUNTIME_FLAG_SCOPE_TYPES = ['global', 'author', 'work'] as const;
export type RuntimeFlagScopeType = (typeof RUNTIME_FLAG_SCOPE_TYPES)[number];

/** dual：前后端同名；service-only：只有后端 env；web-only：只有前端 flag */
export const RUNTIME_FLAG_BINDING_KINDS = ['dual', 'service-only', 'web-only'] as const;
export type RuntimeFlagBindingKind = (typeof RUNTIME_FLAG_BINDING_KINDS)[number];

export const RUNTIME_FLAG_AUDIT_ACTIONS = ['create', 'revoke', 'force_env', 'reload'] as const;
export type RuntimeFlagAuditAction = (typeof RUNTIME_FLAG_AUDIT_ACTIONS)[number];

export const RUNTIME_FLAG_AUDIT_SOURCES = ['api', 'cli', 'test'] as const;
export type RuntimeFlagAuditSource = (typeof RUNTIME_FLAG_AUDIT_SOURCES)[number];

/**
 * 敏感开关精确名单（技术方案 §2.3 / D3）：一开就产生真实模型调用或影响正文写入。
 * 硬约束：禁 global、必须带 ≤24h 到期、必填 reason、同一时间只允许开一个。
 */
export const RUNTIME_FLAG_SENSITIVE_KEYS = [
  'ANNOTATION_LAYER',
  'CHARACTER_PROFILE_CARD',
  'CHARACTER_MEMORY',
  'CHARACTER_DUET',
  'CHARACTER_BINDING_V2',
  'CHARACTER_TEMPORAL_RELATIONS',
  'CHARACTER_MAP',
  'AI_SUBGRAPH_INJECTION',
  'PLOT_CONSISTENCY_CHARACTER_RULES',
  'PLOT_CONSISTENCY_IGNORES'
] as const;
export type RuntimeFlagSensitiveKey = (typeof RUNTIME_FLAG_SENSITIVE_KEYS)[number];

const SENSITIVE_KEY_SET: ReadonlySet<string> = new Set(RUNTIME_FLAG_SENSITIVE_KEYS);

export function isSensitiveRuntimeFlag(flagKey: string): boolean {
  return SENSITIVE_KEY_SET.has(flagKey);
}

/** effective 的告警码（§5.1 半边开启检测 / §5.2 读取失败回落） */
export const RUNTIME_FLAG_WARNING_CODES = [
  // env 默认开、运行态覆盖关（或反之）：半开风险，需要在管理端显式确认
  'ENV_ON_RUNTIME_OFF',
  'RUNTIME_ON_ENV_OFF',
  // 表内非法行被跳过（未知键 / percent 越界 / scope 与 scope_id 不匹配 / 敏感开关 global）
  'INVALID_ROW',
  // force-env 强制位生效中（本进程直到重启）
  'FORCED_ENV',
  // 敏感开关处于开启状态，到期时间临近或已设置
  'SENSITIVE_ACTIVE',
  // service-only：前端没有同名开关，开启后可能出现「API 开但入口不渲染」的半边
  'NO_WEB_FLAG'
] as const;
export type RuntimeFlagWarningCode = (typeof RUNTIME_FLAG_WARNING_CODES)[number];

export const RUNTIME_FLAG_EFFECTIVE_SCOPES = ['env', 'global', 'author', 'work'] as const;
export type RuntimeFlagEffectiveScope = (typeof RUNTIME_FLAG_EFFECTIVE_SCOPES)[number];

/** 业务错误码（HTTP 状态由服务层决定：403 权限 / 404 未启用 / 409 冲突 / 422 校验） */
export const RUNTIME_FLAG_ERROR_CODES = {
  DISABLED: 'RUNTIME_FLAGS_DISABLED',
  FORBIDDEN: 'RUNTIME_FLAG_FORBIDDEN',
  UNKNOWN: 'RUNTIME_FLAG_UNKNOWN',
  INVALID_SCOPE: 'RUNTIME_FLAG_INVALID_SCOPE',
  SENSITIVE_GLOBAL_FORBIDDEN: 'RUNTIME_FLAG_SENSITIVE_GLOBAL_FORBIDDEN',
  EXPIRY_REQUIRED: 'RUNTIME_FLAG_EXPIRY_REQUIRED',
  EXPIRY_TOO_LONG: 'RUNTIME_FLAG_EXPIRY_TOO_LONG',
  // reason 由契约 .min(4) 兜底，服务层保留同码以便 CLI/内部调用复用
  REASON_REQUIRED: 'RUNTIME_FLAG_REASON_REQUIRED',
  SENSITIVE_CONFLICT: 'RUNTIME_FLAG_SENSITIVE_CONFLICT',
  NOT_FOUND: 'RUNTIME_FLAG_NOT_FOUND'
} as const;
export type RuntimeFlagErrorCode = (typeof RUNTIME_FLAG_ERROR_CODES)[keyof typeof RUNTIME_FLAG_ERROR_CODES];

// ───────────────────────────── 前后端绑定表 ─────────────────────────────

export interface RuntimeFlagBinding {
  /** 后端 env 键（大写蛇形）；web-only 为 null */
  envKey: string | null;
  /** 前端 feature flag 键；service-only 为 null */
  webFlag: string | null;
  kind: RuntimeFlagBindingKind;
  /** 敏感开关（必须在 RUNTIME_FLAG_SENSITIVE_KEYS 内）；false/缺省为普通开关 */
  sensitive?: boolean;
}

// 说明：
// 1) dual 只登记「名字能一一对应」的项，映射有歧义的（如 CHAPTER_NAV_AGGREGATE ↔ nav.panels）
//    宁可留 service-only/web-only，也不猜，避免把错误映射当成真源。
// 2) 本表不控制任何行为：它只用于 effective 回包命名、半边开启告警与改名漂移断言。
export const RUNTIME_FLAG_BINDINGS = [
  // ── 知识库 ──
  { envKey: 'KNOWLEDGE_TAG_V2', webFlag: 'knowledge-tag-v2', kind: 'dual' },
  { envKey: 'KNOWLEDGE_INJECTION', webFlag: 'knowledge-injection', kind: 'dual' },
  { envKey: 'KNOWLEDGE_PREVIEW', webFlag: 'knowledge.preview', kind: 'dual' },
  { envKey: 'KNOWLEDGE_MERGE_SUGGESTIONS', webFlag: null, kind: 'service-only' },
  { envKey: 'KNOWLEDGE_WORK_PRIVATE', webFlag: null, kind: 'service-only' },
  // 检索分层软召回 A–E（卷 F §3.2）：只影响 ContextPort 取数分层，无前端同名入口
  { envKey: 'KNOWLEDGE_RECALL_LAYERED', webFlag: null, kind: 'service-only' },
  // ── 正文批注与引用（敏感，含作者/作品白名单语义） ──
  { envKey: 'ANNOTATION_LAYER', webFlag: 'editor.annotationLayer', kind: 'dual', sensitive: true },
  // ── 角色强化（RA 系列，敏感：真实模型调用 / 合并写路径） ──
  { envKey: 'CHARACTER_PROFILE_LINKING', webFlag: null, kind: 'service-only' },
  { envKey: 'CHARACTER_PROFILE_CARD', webFlag: null, kind: 'service-only', sensitive: true },
  { envKey: 'CHARACTER_MEMORY', webFlag: null, kind: 'service-only', sensitive: true },
  { envKey: 'CHARACTER_BINDING_V2', webFlag: null, kind: 'service-only', sensitive: true },
  { envKey: 'CHARACTER_TEMPORAL_RELATIONS', webFlag: null, kind: 'service-only', sensitive: true },
  { envKey: 'CHARACTER_DUET', webFlag: null, kind: 'service-only', sensitive: true },
  // 角色版图 AI 建图（独立能力开关；建图触发真实模型调用并批量写 character_relation）
  { envKey: 'CHARACTER_MAP', webFlag: 'character.map', kind: 'dual', sensitive: true },
  { envKey: 'AI_SUBGRAPH_INJECTION', webFlag: null, kind: 'service-only', sensitive: true },
  // ── 剧情（W17 / W25a / W25b） ──
  { envKey: 'PLOT_FORESHADOW', webFlag: 'plot.foreshadow', kind: 'dual' },
  { envKey: 'PLOT_TIMELINE', webFlag: 'plot.timeline', kind: 'dual' },
  { envKey: 'PLOT_CONSISTENCY', webFlag: 'plot.consistency', kind: 'dual' },
  { envKey: 'PLOT_CONSISTENCY_CHARACTER_RULES', webFlag: null, kind: 'service-only', sensitive: true },
  { envKey: 'PLOT_CONSISTENCY_IGNORES', webFlag: null, kind: 'service-only', sensitive: true },
  { envKey: 'PLOT_HOOKS', webFlag: 'plot.hooks', kind: 'dual' },
  { envKey: 'PLOT_INFO_GAP', webFlag: 'plot.infoGap', kind: 'dual' },
  { envKey: 'PLOT_CAUSAL', webFlag: 'plot.causal', kind: 'dual' },
  { envKey: 'CHARACTER_ARC', webFlag: 'character.arc', kind: 'dual' },
  { envKey: 'PLOT_TEMPLATE_APPLY', webFlag: 'plot.template', kind: 'dual' },
  { envKey: 'PLOT_READER_FEEDBACK', webFlag: 'reader.feedback', kind: 'dual' },
  // D-1=A（剧情规格闭环）：分叉推衍 / 增量差异合并 / 节点起草补齐同名前端对
  { envKey: 'PLOT_DERIVE_FORK', webFlag: 'plot.deriveFork', kind: 'dual' },
  { envKey: 'PLOT_DIFF_MERGE', webFlag: 'plot.diffMerge', kind: 'dual' },
  { envKey: 'PLOT_NODE_HEALTH', webFlag: 'plot.health', kind: 'dual' },
  { envKey: 'PLOT_NODE_DRAFT', webFlag: 'plot.nodeDraft', kind: 'dual' },
  { envKey: 'PLOT_ANCHOR_LIFECYCLE', webFlag: 'plot.anchorLifecycle', kind: 'dual' },
  { envKey: 'PLOT_DRAFT_TRACE', webFlag: 'plot.draftTrace', kind: 'dual' },
  // 剧情 T1.3（F-06，D-1=A 开关成对）：聊天室补齐同名后端键。关闭态 chat-rooms 七端点 404（CHAT_ROOM_DISABLED），
  // 前端 plot.chatRoom 同名对齐（服务端快照优先，关闭即无入口、零请求）；开启后房间 CRUD / step / continue / SSE 可用。
  // 不进敏感名单：同 AI_GENERATION，开启不自动触发模型调用，需作者逐步发起。
  { envKey: 'PLOT_CHAT_ROOM', webFlag: 'plot.chatRoom', kind: 'dual' },
  { envKey: 'WORK_BACKUP', webFlag: 'work.backup', kind: 'dual' },
  // ── 智能推荐 ──
  { envKey: 'RECOMMENDATION_V1', webFlag: 'knowledge.recommend', kind: 'dual' },
  // ── 章节导航 / 工作台 ──
  { envKey: 'CHAPTER_NAV_AGGREGATE', webFlag: null, kind: 'service-only' },
  { envKey: 'CHAPTER_NAV_SEARCH', webFlag: 'nav.search', kind: 'dual' },
  { envKey: 'CHAPTER_NAV_BATCH', webFlag: 'nav.batch', kind: 'dual' },
  { envKey: 'CHAPTER_NAV_LINKAGE', webFlag: 'nav.linkage', kind: 'dual' },
  { envKey: 'CHAPTER_STAGE_PIPELINE', webFlag: 'workbench.stage', kind: 'dual' },
  { envKey: 'WORKBENCH_IMPORT', webFlag: 'workbench.import', kind: 'dual' },
  // ── 功能设置面板（D4：与本表互不替代） ──
  { envKey: 'FEATURE_SETTINGS_PANEL', webFlag: null, kind: 'service-only' },
  // ── 实验功能设置入口（R-2）：dual 同名配对，默认关闭（env 缺省 false、前端默认 false） ──
  // 与 PLOT_CHAT_ROOM 不同：后端没有调用点，服务端值只经 effective 快照下发，用于运行态放量 / 吊销入口。
  // 关闭态：设置页不渲染「实验功能」分组、零请求；开启态：分组内可自助开关联纯前端默认关能力（只写本机）。
  { envKey: 'SETTINGS_EXPERIMENTAL', webFlag: 'settings.experimental', kind: 'dual' },
  // ── AI 与 Agent 平台（批次 2 · D-4=A）：AI 生成 / 协同 Agent / 工作流运行 / ArkClaw ──
  // AI_GENERATION 与前端 editor.aiMenu 同名 dual；其余 3 键 service-only（无前端同名入口）。
  // 均不进敏感名单：关闭态入口返回 404，不产生真实模型调用，无需敏感开关的到期/reason 约束。
  { envKey: 'AI_GENERATION', webFlag: 'editor.aiMenu', kind: 'dual' },
  { envKey: 'COLLAB_AGENT', webFlag: null, kind: 'service-only' },
  { envKey: 'AI_WORKFLOW_RUN', webFlag: null, kind: 'service-only' },
  { envKey: 'ARKCLAW', webFlag: null, kind: 'service-only' },
  // ── Agent 任务浮窗（P4-1）：dual 同名配对，默认关闭（env 缺省 false、前端默认 false） ──
  // 关闭态：写接口 404 + AGENT_TASK_WINDOW_DISABLED，入口保持旧 AI 任务面板；读接口不受门禁，旧记录可读。
  // 开启态：各入口打开浮窗并预填指令与上下文，旧面板入口隐藏；回退只需关闭开关，不删除会话数据。
  { envKey: 'AGENT_TASK_WINDOW', webFlag: 'agent.taskWindow', kind: 'dual' },
  // ── 模型配置中心（P2）：统一模型绑定解析入口，service-only（前端用 readServiceOnlyFlag 门控） ──
  // 默认关：关闭时保持既有模型解析路径与界面行为；开启后界面出现「默认与覆盖」配置入口。
  { envKey: 'MODEL_CONFIG_CENTER', webFlag: null, kind: 'service-only' },
  // ── 纯前端开关（服务端不下发、不参与 resolve） ──
  { envKey: null, webFlag: 'editor.contextMenu', kind: 'web-only' },
  { envKey: null, webFlag: 'editor.selectionBar', kind: 'web-only' },
  { envKey: null, webFlag: 'editor.perfDecorations', kind: 'web-only' },
  { envKey: null, webFlag: 'editor.linkage', kind: 'web-only' },
  { envKey: null, webFlag: 'editor.multiTab', kind: 'web-only' },
  { envKey: null, webFlag: 'palette.enabled', kind: 'web-only' },
  { envKey: null, webFlag: 'knowledge-refs', kind: 'web-only' },
  { envKey: null, webFlag: 'nav.health', kind: 'web-only' },
  { envKey: null, webFlag: 'nav.panels', kind: 'web-only' },
  { envKey: null, webFlag: 'nav.meta', kind: 'web-only' },
  { envKey: null, webFlag: 'nav.keyboard', kind: 'web-only' },
  { envKey: null, webFlag: 'workbench.layout', kind: 'web-only' },
  { envKey: null, webFlag: 'workbench.session', kind: 'web-only' },
  { envKey: null, webFlag: 'workbench.rhythm', kind: 'web-only' },
  { envKey: null, webFlag: 'workbench.voice', kind: 'web-only' },
  { envKey: null, webFlag: 'editor.selectionSemantic', kind: 'web-only' },
  { envKey: null, webFlag: 'editor.selectionEntity', kind: 'web-only' },
  { envKey: null, webFlag: 'editor.selectionGranularity', kind: 'web-only' },
  { envKey: null, webFlag: 'editor.selectionDiscoverability', kind: 'web-only' },
  { envKey: null, webFlag: 'editor.chapterOutline', kind: 'web-only' },
  { envKey: null, webFlag: 'editor.findReplace', kind: 'web-only' },
  { envKey: null, webFlag: 'editor.pasteSanitize', kind: 'web-only' },
  { envKey: null, webFlag: 'editor.consistencyChapter', kind: 'web-only' },
  { envKey: null, webFlag: 'editor.resumePosition', kind: 'web-only' },
  { envKey: null, webFlag: 'editor.sessionStats', kind: 'web-only' },
  { envKey: null, webFlag: 'editor.characterHover', kind: 'web-only' },
  { envKey: null, webFlag: 'editor.readingMode', kind: 'web-only' },
  { envKey: null, webFlag: 'editor.chapterExport', kind: 'web-only' },
  { envKey: null, webFlag: 'editor.paperTheme', kind: 'web-only' },
  { envKey: null, webFlag: 'editor.workReplace', kind: 'web-only' }
] as const satisfies readonly RuntimeFlagBinding[];

export type RuntimeFlagBindingInput = (typeof RUNTIME_FLAG_BINDINGS)[number];

const ENV_KEY_PATTERN = /^[A-Z][A-Z0-9_]*$/;
const WEB_FLAG_PATTERN = /^[a-z][a-zA-Z0-9]*([.-][a-zA-Z0-9]+)*$/;

/** 绑定表结构不变量：返回错误列表，空数组表示通过（C2 契约断言，纯函数可测） */
export function validateRuntimeFlagBindings(
  bindings: readonly RuntimeFlagBinding[] = RUNTIME_FLAG_BINDINGS as readonly RuntimeFlagBinding[]
): string[] {
  const errors: string[] = [];
  const envKeys = new Set<string>();
  const webFlags = new Set<string>();

  for (const binding of bindings) {
    const label = binding.envKey ?? binding.webFlag ?? '<empty>';
    if (!RUNTIME_FLAG_BINDING_KINDS.includes(binding.kind)) {
      errors.push(`kind 非法：${label}`);
      continue;
    }
    if (binding.kind === 'web-only') {
      if (binding.envKey !== null) errors.push(`web-only 不得有 envKey：${label}`);
      if (!binding.webFlag) errors.push(`web-only 必须给 webFlag：${label}`);
      if (binding.sensitive) errors.push(`web-only 不得标敏感：${label}`);
    } else if (binding.kind === 'service-only') {
      if (!binding.envKey) errors.push(`service-only 必须给 envKey：${label}`);
      if (binding.webFlag !== null) errors.push(`service-only 不得有 webFlag：${label}`);
    } else {
      if (!binding.envKey || !binding.webFlag) errors.push(`dual 必须同时给 envKey 与 webFlag：${label}`);
    }
    if (binding.envKey !== null) {
      if (!ENV_KEY_PATTERN.test(binding.envKey)) errors.push(`envKey 不符合大写蛇形：${binding.envKey}`);
      if (envKeys.has(binding.envKey)) errors.push(`envKey 重复：${binding.envKey}`);
      envKeys.add(binding.envKey);
    }
    if (binding.webFlag !== null) {
      if (!WEB_FLAG_PATTERN.test(binding.webFlag)) errors.push(`webFlag 不符合前端命名：${binding.webFlag}`);
      if (webFlags.has(binding.webFlag)) errors.push(`webFlag 重复：${binding.webFlag}`);
      webFlags.add(binding.webFlag);
    }
    // 敏感标记必须与精确名单一致，双向都不许漂移
    const listed = binding.envKey !== null && SENSITIVE_KEY_SET.has(binding.envKey);
    if (listed !== (binding.sensitive === true)) {
      errors.push(`敏感标记与名单不一致：${label}`);
    }
  }

  for (const key of RUNTIME_FLAG_SENSITIVE_KEYS) {
    if (!envKeys.has(key)) errors.push(`敏感开关未登记绑定：${key}`);
  }

  return errors;
}

/** 启动断言：不变量不通过即抛错，避免错误绑定表上线 */
export function assertRuntimeFlagBindings(
  bindings: readonly RuntimeFlagBinding[] = RUNTIME_FLAG_BINDINGS as readonly RuntimeFlagBinding[]
): void {
  const errors = validateRuntimeFlagBindings(bindings);
  if (errors.length > 0) {
    throw new Error(`运行态开关绑定表不变量校验失败：\n- ${errors.join('\n- ')}`);
  }
}

// ───────────────────────────── 查询辅助 ─────────────────────────────

const ENV_KEY_BY_BINDING = new Map<string, RuntimeFlagBinding>();
const BINDING_BY_WEB_FLAG = new Map<string, RuntimeFlagBinding>();
for (const binding of RUNTIME_FLAG_BINDINGS as readonly RuntimeFlagBinding[]) {
  if (binding.envKey) ENV_KEY_BY_BINDING.set(binding.envKey, binding);
  if (binding.webFlag) BINDING_BY_WEB_FLAG.set(binding.webFlag, binding);
}

/** env 键是否已登记（PUT 校验未知键用） */
export function isRuntimeFlagEnvKey(flagKey: string): boolean {
  return ENV_KEY_BY_BINDING.has(flagKey);
}

export function getRuntimeFlagBindingByEnvKey(flagKey: string): RuntimeFlagBinding | undefined {
  return ENV_KEY_BY_BINDING.get(flagKey);
}

export function getRuntimeFlagBindingByWebFlag(webFlag: string): RuntimeFlagBinding | undefined {
  return BINDING_BY_WEB_FLAG.get(webFlag);
}

// ───────────────────────────── 时间与分桶 ─────────────────────────────

const isoDateTime = z.string().datetime({ offset: true });

/** 作者维度百分比分桶：hash(authorId + flagKey) % 100，跨进程恒定（§3.2） */
export function runtimeFlagBucket(authorId: string, flagKey: string): number {
  // MurmurHash3 x86_32：纯 JS 实现，Node 与浏览器结果一致；相比 FNV-1a 对
  // 「author-0 … author-999」这类相邻字符串的桶分布明显更均匀（1000 采样偏差可控）。
  const input = `${authorId}:${flagKey}`;
  const bytes = new TextEncoder().encode(input);
  const c1 = 0xcc9e2d51;
  const c2 = 0x1b873593;
  let hash = 0;
  const blockCount = bytes.length >>> 2;
  for (let index = 0; index < blockCount; index += 1) {
    let block =
      (bytes[index * 4]! |
        (bytes[index * 4 + 1]! << 8) |
        (bytes[index * 4 + 2]! << 16) |
        (bytes[index * 4 + 3]! << 24)) >>> 0;
    block = Math.imul(block, c1) >>> 0;
    block = ((block << 15) | (block >>> 17)) >>> 0;
    block = Math.imul(block, c2) >>> 0;
    hash ^= block;
    hash = ((hash << 13) | (hash >>> 19)) >>> 0;
    hash = (Math.imul(hash, 5) + 0xe6546b64) >>> 0;
  }
  let tail = 0;
  const rest = bytes.length & 3;
  const base = blockCount * 4;
  if (rest === 3) tail ^= bytes[base + 2]! << 16;
  if (rest >= 2) tail ^= bytes[base + 1]! << 8;
  if (rest >= 1) {
    tail ^= bytes[base]!;
    tail = Math.imul(tail, c1) >>> 0;
    tail = ((tail << 15) | (tail >>> 17)) >>> 0;
    tail = Math.imul(tail, c2) >>> 0;
    hash ^= tail;
  }
  hash ^= bytes.length;
  // fmix32
  hash ^= hash >>> 16;
  hash = Math.imul(hash, 0x85ebca6b) >>> 0;
  hash ^= hash >>> 13;
  hash = Math.imul(hash, 0xc2b2ae35) >>> 0;
  hash ^= hash >>> 16;
  return (hash >>> 0) % 100;
}

// ───────────────────────────── effective ─────────────────────────────

export const runtimeFlagWarningSchema = z.object({
  code: z.enum(RUNTIME_FLAG_WARNING_CODES),
  flag_key: z.string().nullable(),
  message: z.string().min(1)
});
export type RuntimeFlagWarning = z.infer<typeof runtimeFlagWarningSchema>;

export const runtimeFlagEffectiveItemSchema = z.object({
  flag_key: z.string(),
  web_flag: z.string().nullable(),
  kind: z.enum(RUNTIME_FLAG_BINDING_KINDS),
  sensitive: z.boolean(),
  /** env 默认值（现状默认，A 兜底） */
  env_value: z.boolean(),
  /** 该上下文（作者/作品）下运行态覆盖后的生效值 */
  effective_value: z.boolean(),
  /** 生效值来自哪一层 */
  scope: z.enum(RUNTIME_FLAG_EFFECTIVE_SCOPES),
  /** 覆盖行到期时间（仅 scope != env 时有值） */
  expires_at: isoDateTime.nullable(),
  overridden: z.boolean()
});
export type RuntimeFlagEffectiveItem = z.infer<typeof runtimeFlagEffectiveItemSchema>;

/** GET /runtime-flags/effective（§3.3 / §5.1） */
export const runtimeFlagsEffectiveSchema = z.object({
  /** RUNTIME_FLAGS_ENABLED；false 时 effective 等于 env，且不会查库 */
  enabled: z.boolean(),
  /** 进程内快照版本号，每次重建 +1（reload 后必然增大） */
  version: z.number().int().nonnegative(),
  generated_at: isoDateTime,
  /** force-env 强制位是否生效（本进程直到重启） */
  forced_env: z.boolean(),
  flags: z.array(runtimeFlagEffectiveItemSchema),
  warnings: z.array(runtimeFlagWarningSchema)
});
export type RuntimeFlagsEffective = z.infer<typeof runtimeFlagsEffectiveSchema>;

// ───────────────────────────── 台账（§5.3） ─────────────────────────────

export const RUNTIME_FLAG_LEDGER_STATUSES = ['active', 'revoked', 'expired'] as const;
export type RuntimeFlagLedgerStatus = (typeof RUNTIME_FLAG_LEDGER_STATUSES)[number];

export const runtimeFlagLedgerRowSchema = z.object({
  id: z.string().uuid(),
  flag_key: z.string(),
  scope_type: z.enum(RUNTIME_FLAG_SCOPE_TYPES),
  scope_id: z.string().uuid().nullable(),
  percent: z.number().int().nullable(),
  enabled: z.boolean(),
  reason: z.string(),
  created_by: z.string().uuid(),
  created_at: isoDateTime,
  expires_at: isoDateTime.nullable(),
  revoked_at: isoDateTime.nullable(),
  status: z.enum(RUNTIME_FLAG_LEDGER_STATUSES)
});
export type RuntimeFlagLedgerRow = z.infer<typeof runtimeFlagLedgerRowSchema>;

export const RUNTIME_FLAG_LEDGER_FORMATS = ['json', 'csv'] as const;
export type RuntimeFlagLedgerFormat = (typeof RUNTIME_FLAG_LEDGER_FORMATS)[number];

export const runtimeFlagsLedgerQuerySchema = z.object({
  format: z.enum(RUNTIME_FLAG_LEDGER_FORMATS).default('json')
});
export type RuntimeFlagsLedgerQuery = z.infer<typeof runtimeFlagsLedgerQuerySchema>;

export const runtimeFlagsLedgerSchema = z.object({
  generated_at: isoDateTime,
  rows: z.array(runtimeFlagLedgerRowSchema)
});
export type RuntimeFlagsLedger = z.infer<typeof runtimeFlagsLedgerSchema>;

// ───────────────────────────── 审计（§四） ─────────────────────────────

export const runtimeFlagAuditRowSchema = z.object({
  id: z.string().uuid(),
  flag_key: z.string(),
  action: z.enum(RUNTIME_FLAG_AUDIT_ACTIONS),
  scope_type: z.enum(RUNTIME_FLAG_SCOPE_TYPES).nullable(),
  scope_id: z.string().uuid().nullable(),
  enabled: z.boolean().nullable(),
  percent: z.number().int().nullable(),
  reason: z.string().nullable(),
  actor_id: z.string().uuid().nullable(),
  actor_role: z.string().nullable(),
  source: z.enum(RUNTIME_FLAG_AUDIT_SOURCES),
  created_at: isoDateTime
});
export type RuntimeFlagAuditRow = z.infer<typeof runtimeFlagAuditRowSchema>;

/** GET /runtime-flags/audits（只读、分页，§四） */
export const runtimeFlagAuditsQuerySchema = z.object({
  flag_key: z.string().min(1).max(64).optional(),
  from: isoDateTime.optional(),
  to: isoDateTime.optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  offset: z.coerce.number().int().min(0).default(0)
});
export type RuntimeFlagAuditsQuery = z.infer<typeof runtimeFlagAuditsQuerySchema>;

export const runtimeFlagAuditsResponseSchema = z.object({
  rows: z.array(runtimeFlagAuditRowSchema),
  total: z.number().int().nonnegative(),
  limit: z.number().int().positive(),
  offset: z.number().int().nonnegative()
});
export type RuntimeFlagAuditsResponse = z.infer<typeof runtimeFlagAuditsResponseSchema>;

// ───────────────────────────── 写入（§四） ─────────────────────────────

/** reason 最少 4 字符（与迁移 CHECK 一致） */
export const RUNTIME_FLAG_REASON_MIN = 4;
export const RUNTIME_FLAG_REASON_MAX = 200;

export const runtimeFlagUpsertRequestSchema = z
  .object({
    flag_key: z.string().regex(ENV_KEY_PATTERN, 'flag_key 必须是后端 env 键名（大写蛇形）'),
    scope_type: z.enum(RUNTIME_FLAG_SCOPE_TYPES),
    scope_id: z.string().uuid().nullable().optional(),
    enabled: z.boolean(),
    percent: z.number().int().min(0).max(100).nullable().optional(),
    reason: z.string().trim().min(RUNTIME_FLAG_REASON_MIN).max(RUNTIME_FLAG_REASON_MAX),
    expires_at: isoDateTime.nullable().optional()
  })
  .strict()
  .superRefine((input, ctx) => {
    const scopeId = input.scope_id ?? null;
    if (input.scope_type === 'global' && scopeId !== null) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['scope_id'], message: 'global 作用域不得指定 scope_id' });
    }
    if (input.scope_type !== 'global' && scopeId === null) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['scope_id'],
        message: `${input.scope_type} 作用域必须指定 scope_id`
      });
    }
    // D2：作品维度不做百分比，percent 仅 author
    const percent = input.percent ?? null;
    if (percent !== null && input.scope_type !== 'author') {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['percent'], message: 'percent 仅用于 author 作用域' });
    }
  });
export type RuntimeFlagUpsertRequest = z.infer<typeof runtimeFlagUpsertRequestSchema>;

export const runtimeFlagRevokeRequestSchema = z
  .object({
    reason: z.string().trim().min(RUNTIME_FLAG_REASON_MIN).max(RUNTIME_FLAG_REASON_MAX)
  })
  .strict();
export type RuntimeFlagRevokeRequest = z.infer<typeof runtimeFlagRevokeRequestSchema>;

/** POST /runtime-flags/reload：可选 reason，缺省由服务层写入固定文案 */
export const runtimeFlagReloadRequestSchema = z
  .object({
    reason: z.string().trim().min(RUNTIME_FLAG_REASON_MIN).max(RUNTIME_FLAG_REASON_MAX).optional()
  })
  .strict()
  .optional();
export type RuntimeFlagReloadRequest = z.infer<typeof runtimeFlagReloadRequestSchema>;

export const runtimeFlagForceEnvRequestSchema = runtimeFlagRevokeRequestSchema;
export type RuntimeFlagForceEnvRequest = z.infer<typeof runtimeFlagForceEnvRequestSchema>;

export const runtimeFlagForceEnvResponseSchema = z.object({
  forced_env: z.boolean(),
  version: z.number().int().nonnegative()
});
export type RuntimeFlagForceEnvResponse = z.infer<typeof runtimeFlagForceEnvResponseSchema>;

export const runtimeFlagReloadResponseSchema = z.object({
  reloaded: z.boolean(),
  version: z.number().int().nonnegative(),
  rows: z.number().int().nonnegative(),
  invalid_rows: z.number().int().nonnegative(),
  /** reload 失败时保留上一份快照，这里回传错误摘要（不抛错到业务） */
  error: z.string().nullable()
});
export type RuntimeFlagReloadResponse = z.infer<typeof runtimeFlagReloadResponseSchema>;
