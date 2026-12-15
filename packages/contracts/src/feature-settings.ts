// W28 T01 功能常量与设置面板契约：65 项唯一注册表与不变量。
// 口径来源：功能常量与设置面板设计 v1.1 §三（清单、等级、范围、容量硬顶）、
// 功能常量与设置面板技术方案 v0.2 §三（字段与不变量）。
// 注册表是前后端唯一事实源：面板定义、等级、来源与运行时读取都从这里取，前端不内置第二份清单。
import { z } from 'zod';

// ───────────────────────────── 枚举与类型 ─────────────────────────────

export const FEATURE_SETTING_CATEGORIES = ['writing', 'knowledge', 'character', 'plot', 'ai', 'interface'] as const;
export type FeatureSettingCategory = (typeof FEATURE_SETTING_CATEGORIES)[number];

/** 分类中文名（面板分区标题） */
export const FEATURE_SETTING_CATEGORY_LABELS: Record<FeatureSettingCategory, string> = {
  writing: '写作与编辑器',
  knowledge: '知识库',
  character: '角色与关系',
  plot: '剧情、协同与导入',
  ai: '智能体与生成',
  interface: '界面与体验'
};

export const FEATURE_SETTING_LEVELS = ['basic', 'advanced', 'locked'] as const;
export type FeatureSettingLevel = (typeof FEATURE_SETTING_LEVELS)[number];

export const FEATURE_SETTING_SOURCE_KINDS = ['contract', 'service', 'ui', 'env'] as const;
export type FeatureSettingSourceKind = (typeof FEATURE_SETTING_SOURCE_KINDS)[number];

export const FEATURE_SETTING_RUNTIME_STATES = ['active', 'display_only', 'pending_wire'] as const;
export type FeatureSettingRuntimeState = (typeof FEATURE_SETTING_RUNTIME_STATES)[number];

/** 锁定原因四类：安全限额 / 契约约束 / 成本保护 / 布局几何 */
export const FEATURE_SETTING_LOCK_REASONS = ['security', 'contract', 'cost', 'geometry'] as const;
export type FeatureSettingLockReason = (typeof FEATURE_SETTING_LOCK_REASONS)[number];

export const FEATURE_SETTING_TYPES = ['number', 'boolean', 'string'] as const;
export type FeatureSettingType = (typeof FEATURE_SETTING_TYPES)[number];

export type FeatureSettingValue = number | boolean | string;

export interface FeatureSettingDefinition {
  /** 稳定键，发布后不复用 */
  key: string;
  category: FeatureSettingCategory;
  /** 中文名（作者可懂，不用内部代号） */
  label: string;
  /** 影响：这个值改变什么行为 */
  description: string;
  /** 调整后果：调大/调小的代价 */
  impact: string;
  type: FeatureSettingType;
  default: FeatureSettingValue;
  /** 数值下限；字符串/布尔不设 */
  min?: number;
  /** 数值上限；字符串/布尔不设 */
  max?: number;
  unit?: string;
  level: FeatureSettingLevel;
  source_kind: FeatureSettingSourceKind;
  /** 契约 .max()；有值必须锁定 */
  contract_max?: number;
  /** 容量类服务端硬顶；运行时取 min(作者值, hard_max) */
  hard_max?: number;
  runtime_state: FeatureSettingRuntimeState;
  lock_reason?: FeatureSettingLockReason;
  deprecated?: boolean;
  /** 来源代码路径或契约文件（面板「来源」一栏） */
  source: string;
}

/** 设计稿 v1.1 §2.3 / §3.10 的计数口径，注册表不得漂移 */
export const FEATURE_SETTING_COUNTS = { total: 65, basic: 7, advanced: 26, locked: 32 } as const;

/** 设计稿 §2.4 的分类分布 */
export const FEATURE_SETTING_CATEGORY_COUNTS: Record<FeatureSettingCategory, number> = {
  writing: 10,
  knowledge: 18,
  character: 9,
  plot: 8,
  ai: 6,
  interface: 14
};

/** 6 个契约锁定项（设计稿 §3.11 附注、技术方案 §3.2 不变量 3）：不得进入高级表 */
export const CONTRACT_LOCKED_KEYS = [
  'character.alias_max',
  'character.attributes_max',
  'character.owners_max',
  'knowledge.upload_file_count_max',
  'plot.chat_room_max_per_work',
  'ai.workflow_version_max'
] as const;
export type ContractLockedKey = (typeof CONTRACT_LOCKED_KEYS)[number];

const KEY_PATTERN = /^[a-z][a-z0-9_]*\.[a-z0-9_]+$/;

// ───────────────────────────── 65 项注册表 ─────────────────────────────

export const FEATURE_SETTINGS = [
  // ── §3.1 写作与编辑器（8 项） ──
  {
    key: 'writing.autosave_delay_ms',
    category: 'writing',
    label: '自动保存延迟',
    description: '停止输入后多久同步云端',
    impact: '调小更实时但请求更多，调大更省请求但异常关闭可能多丢一段',
    type: 'number',
    default: 300,
    min: 100,
    max: 5000,
    unit: '毫秒',
    level: 'basic',
    source_kind: 'ui',
    runtime_state: 'active',
    source: 'apps/web/src/editor/use-chapter-writer.ts'
  },
  {
    key: 'writing.knowledge_page_size',
    category: 'writing',
    label: '知识检索每页条数',
    description: '知识库检索每页条数',
    impact: '过大首屏变慢，过小翻页频繁',
    type: 'number',
    default: 20,
    min: 5,
    max: 100,
    unit: '条',
    level: 'basic',
    source_kind: 'ui',
    runtime_state: 'active',
    source: 'apps/web/src/knowledge/knowledge-panel.tsx'
  },
  {
    key: 'writing.chapter_title_max',
    category: 'writing',
    label: '章节标题上限',
    description: '章节标题契约上限',
    impact: '改小会使存量标题不可编辑，改大需同步契约',
    type: 'number',
    default: 120,
    min: 1,
    max: 120,
    unit: '字',
    level: 'locked',
    source_kind: 'contract',
    contract_max: 120,
    runtime_state: 'display_only',
    lock_reason: 'contract',
    source: 'packages/contracts/src/writing.ts'
  },
  {
    key: 'writing.selection_max_chars',
    category: 'writing',
    label: '划词改写选区上限',
    description: '单次划词改写选区上限',
    impact: '过大增加模型成本与超时风险，服务端仍需硬上限',
    type: 'number',
    default: 4000,
    min: 500,
    max: 20000,
    unit: '字',
    level: 'advanced',
    source_kind: 'service',
    runtime_state: 'pending_wire',
    source: 'apps/api/src/editor/selection-task.service.ts'
  },
  {
    key: 'writing.selection_max_candidates',
    category: 'writing',
    label: '改写候选数',
    description: '一次划词改写返回的候选数',
    impact: '调大提高生成成本与等待时间',
    type: 'number',
    default: 3,
    min: 1,
    max: 5,
    unit: '个',
    level: 'advanced',
    source_kind: 'service',
    runtime_state: 'pending_wire',
    source: 'apps/api/src/editor/selection-task.service.ts'
  },
  {
    key: 'writing.selection_rate_limit_max',
    category: 'writing',
    label: '划词改写频率上限',
    description: '60 秒窗口内划词改写次数上限',
    impact: '调大增加模型成本与误触风险，属安全限额',
    type: 'number',
    default: 10,
    min: 1,
    max: 10,
    unit: '次/60秒',
    level: 'locked',
    source_kind: 'service',
    runtime_state: 'display_only',
    lock_reason: 'security',
    source: 'apps/api/src/editor/selection-task.service.ts'
  },
  {
    key: 'writing.continue_before_limit',
    category: 'writing',
    label: '续写前文上限',
    description: '续写最多带入多少前文',
    impact: '过大挤占上下文，过小可能接不上',
    type: 'number',
    default: 2000,
    min: 200,
    max: 20000,
    unit: '字',
    level: 'advanced',
    source_kind: 'service',
    runtime_state: 'pending_wire',
    source: 'apps/api/src/ai/selection-rewrite.provider.ts'
  },
  {
    key: 'writing.prompt_budget_chars',
    category: 'writing',
    label: '改写提示词预算',
    description: '改写提示词的上下文预算',
    impact: '与模型上下文窗口绑定，超限会被截断',
    type: 'number',
    default: 6000,
    min: 1000,
    max: 32000,
    unit: '字',
    level: 'advanced',
    source_kind: 'service',
    runtime_state: 'pending_wire',
    source: 'apps/api/src/ai/selection-rewrite.provider.ts'
  },

  // ── §3.2 知识库（17 项） ──
  {
    key: 'knowledge.upload_max_mb',
    category: 'knowledge',
    label: '知识库上传文件上限',
    description: '单个知识文件上传上限',
    impact: '调大增加解析内存与超时风险',
    type: 'number',
    default: 20,
    min: 1,
    max: 200,
    unit: 'MB',
    level: 'advanced',
    source_kind: 'service',
    hard_max: 200,
    runtime_state: 'pending_wire',
    source: 'apps/api/src/knowledge/upload.parser.ts'
  },
  {
    key: 'knowledge.upload_file_count_max',
    category: 'knowledge',
    label: '单次上传文件数',
    description: '单次上传/导入的文件数上限',
    impact: '对应队列容量，契约锁定，调大会压垮队列',
    type: 'number',
    default: 10,
    min: 1,
    max: 10,
    unit: '个',
    level: 'locked',
    source_kind: 'contract',
    contract_max: 10,
    runtime_state: 'display_only',
    lock_reason: 'contract',
    source: 'packages/contracts/src/knowledge-job.ts'
  },
  {
    key: 'knowledge.text_max_chars',
    category: 'knowledge',
    label: '单条知识正文上限',
    description: '单条知识正文长度上限',
    impact: '契约约束，改小会使存量正文不可保存',
    type: 'number',
    default: 20000000,
    min: 1,
    max: 20000000,
    unit: '字',
    level: 'locked',
    source_kind: 'contract',
    contract_max: 20000000,
    runtime_state: 'display_only',
    lock_reason: 'contract',
    source: 'packages/contracts/src/knowledge.ts'
  },
  {
    key: 'knowledge.title_max',
    category: 'knowledge',
    label: '知识标题上限',
    description: '知识条目标题长度上限',
    impact: '契约约束，改小会使存量标题不可编辑',
    type: 'number',
    default: 200,
    min: 1,
    max: 200,
    unit: '字',
    level: 'locked',
    source_kind: 'contract',
    contract_max: 200,
    runtime_state: 'display_only',
    lock_reason: 'contract',
    source: 'packages/contracts/src/knowledge.ts'
  },
  {
    key: 'knowledge.section_content_max',
    category: 'knowledge',
    label: '结构化字段上限',
    description: '结构化字段单字段长度上限',
    impact: '契约约束，改小会使存量字段不可保存',
    type: 'number',
    default: 20000,
    min: 1,
    max: 20000,
    unit: '字',
    level: 'locked',
    source_kind: 'contract',
    contract_max: 20000,
    runtime_state: 'display_only',
    lock_reason: 'contract',
    source: 'packages/contracts/src/knowledge.ts'
  },
  {
    key: 'knowledge.tag_name_max',
    category: 'knowledge',
    label: '标签长度上限',
    description: '单个知识标签长度上限',
    impact: '契约约束，改小会使存量标签不可编辑',
    type: 'number',
    default: 40,
    min: 1,
    max: 40,
    unit: '字',
    level: 'locked',
    source_kind: 'contract',
    contract_max: 40,
    runtime_state: 'display_only',
    lock_reason: 'contract',
    source: 'packages/contracts/src/knowledge.ts'
  },
  {
    key: 'knowledge.tag_count_max',
    category: 'knowledge',
    label: '标签数量上限',
    description: '单条知识可挂标签数',
    impact: '契约约束，改小会使存量标签超限',
    type: 'number',
    default: 20,
    min: 1,
    max: 20,
    unit: '个',
    level: 'locked',
    source_kind: 'contract',
    contract_max: 20,
    runtime_state: 'display_only',
    lock_reason: 'contract',
    source: 'packages/contracts/src/knowledge.ts'
  },
  {
    key: 'knowledge.batch_max',
    category: 'knowledge',
    label: '批量操作上限',
    description: '批量删除/移动/打标的条目上限',
    impact: '契约约束，调大会一次性拖垮服务',
    type: 'number',
    default: 200,
    min: 1,
    max: 200,
    unit: '条',
    level: 'locked',
    source_kind: 'contract',
    contract_max: 200,
    runtime_state: 'display_only',
    lock_reason: 'contract',
    source: 'packages/contracts/src/knowledge.ts'
  },
  {
    key: 'knowledge.excerpt_max',
    category: 'knowledge',
    label: '摘要长度上限',
    description: '列表与搜索摘要长度上限',
    impact: '契约约束，调大会拉长列表渲染',
    type: 'number',
    default: 160,
    min: 1,
    max: 160,
    unit: '字',
    level: 'locked',
    source_kind: 'contract',
    contract_max: 160,
    runtime_state: 'display_only',
    lock_reason: 'contract',
    source: 'packages/contracts/src/knowledge.ts'
  },
  {
    key: 'knowledge.backup_entries_max',
    category: 'knowledge',
    label: '备份条目上限',
    description: '单次备份/恢复条目数上限',
    impact: '契约约束，调大会拉长备份窗口',
    type: 'number',
    default: 2000,
    min: 1,
    max: 2000,
    unit: '条',
    level: 'locked',
    source_kind: 'contract',
    contract_max: 2000,
    runtime_state: 'display_only',
    lock_reason: 'contract',
    source: 'packages/contracts/src/knowledge-portability.ts'
  },
  {
    key: 'knowledge.backup_links_max',
    category: 'knowledge',
    label: '备份关联上限',
    description: '单次备份/恢复关联数上限',
    impact: '契约约束，调大会拉长备份窗口',
    type: 'number',
    default: 5000,
    min: 1,
    max: 5000,
    unit: '条',
    level: 'locked',
    source_kind: 'contract',
    contract_max: 5000,
    runtime_state: 'display_only',
    lock_reason: 'contract',
    source: 'packages/contracts/src/knowledge-portability.ts'
  },
  {
    key: 'knowledge.chunk_threshold',
    category: 'knowledge',
    label: '解析分块阈值',
    description: '超长文本触发分块的阈值',
    impact: '调小增加模型调用次数，调大可能超上下文',
    type: 'number',
    default: 6000,
    min: 1000,
    max: 32000,
    unit: '字',
    level: 'advanced',
    source_kind: 'service',
    runtime_state: 'pending_wire',
    source: 'apps/api/src/knowledge/knowledge-parser.service.ts'
  },
  {
    key: 'knowledge.structure_input_max_chars',
    category: 'knowledge',
    label: '结构解析输入上限',
    description: '结构解析输入长度上限，保护上下文',
    impact: '调大可能超模型上下文并拖长解析',
    type: 'number',
    default: 8000000,
    min: 1,
    max: 8000000,
    unit: '字',
    level: 'locked',
    source_kind: 'service',
    runtime_state: 'display_only',
    lock_reason: 'cost',
    source: 'apps/api/src/knowledge/structure.provider.ts'
  },
  {
    key: 'knowledge.link_similarity_threshold',
    category: 'knowledge',
    label: '自动关联相似度',
    description: '自动关联知识条目的相似度阈值',
    impact: '调低引入弱相关，调高可能漏关联',
    type: 'number',
    default: 0.15,
    min: 0,
    max: 1,
    level: 'advanced',
    source_kind: 'service',
    runtime_state: 'pending_wire',
    source: 'apps/api/src/knowledge/knowledge-linker.service.ts'
  },
  {
    key: 'knowledge.structure_similarity_threshold',
    category: 'knowledge',
    label: '结构去重相似度',
    description: '结构化去重的相似度阈值',
    impact: '过低会误合并，过高会漏合并',
    type: 'number',
    default: 0.35,
    min: 0,
    max: 1,
    level: 'advanced',
    source_kind: 'service',
    runtime_state: 'pending_wire',
    source: 'apps/api/src/knowledge/knowledge-structure.handler.ts'
  },
  {
    key: 'knowledge.confidence_auto_threshold',
    category: 'knowledge',
    label: '类型识别自动采纳阈值',
    description: '类型识别结果自动采纳的置信度阈值',
    impact: '调低会更多自动分类，调高需要更多人工确认',
    type: 'number',
    default: 0.75,
    min: 0,
    max: 1,
    level: 'advanced',
    source_kind: 'service',
    runtime_state: 'pending_wire',
    source: 'apps/api/src/knowledge/knowledge-type-orchestrator.ts'
  },
  {
    key: 'knowledge.confidence_confirm_threshold',
    category: 'knowledge',
    label: '类型识别待确认阈值',
    description: '类型识别进入待确认的置信度阈值',
    impact: '需低于自动采纳阈值，调高会更多自动分类',
    type: 'number',
    default: 0.5,
    min: 0,
    max: 1,
    level: 'advanced',
    source_kind: 'service',
    runtime_state: 'pending_wire',
    source: 'apps/api/src/knowledge/knowledge-type-orchestrator.ts'
  },

  // ── §3.3 角色与关系（8 项） ──
  {
    key: 'character.alias_max',
    category: 'character',
    label: '角色别名上限',
    description: '单个角色的别名数量上限',
    impact: '契约锁定，调大需先改契约',
    type: 'number',
    default: 10,
    min: 1,
    max: 10,
    unit: '个',
    level: 'locked',
    source_kind: 'contract',
    contract_max: 10,
    runtime_state: 'display_only',
    lock_reason: 'contract',
    source: 'packages/contracts/src/character.ts'
  },
  {
    key: 'character.attributes_max',
    category: 'character',
    label: '角色自定义属性上限',
    description: '单个角色自定义属性条数上限',
    impact: '契约锁定，调大需先改契约',
    type: 'number',
    default: 20,
    min: 1,
    max: 20,
    unit: '条',
    level: 'locked',
    source_kind: 'contract',
    contract_max: 20,
    runtime_state: 'display_only',
    lock_reason: 'contract',
    source: 'packages/contracts/src/character.ts'
  },
  {
    key: 'character.list_default_limit',
    category: 'character',
    label: '角色列表默认条数',
    description: '未指定 limit 时角色列表默认返回数',
    impact: '过大首屏与画布变慢',
    type: 'number',
    default: 200,
    min: 20,
    max: 1000,
    unit: '条',
    level: 'advanced',
    source_kind: 'service',
    runtime_state: 'pending_wire',
    source: 'apps/api/src/character/character.controller.ts'
  },
  {
    key: 'character.list_max_limit',
    category: 'character',
    label: '角色列表单次上限',
    description: '角色列表单次最多返回数',
    impact: '需大于等于默认值，过大影响画布性能',
    type: 'number',
    default: 500,
    min: 20,
    max: 2000,
    unit: '条',
    level: 'advanced',
    source_kind: 'service',
    hard_max: 2000,
    runtime_state: 'pending_wire',
    source: 'apps/api/src/character/character.controller.ts'
  },
  {
    key: 'character.owners_max',
    category: 'character',
    label: '剧情节点归属角色上限',
    description: '单个剧情节点可归属的角色数上限',
    impact: '契约锁定，调大需先改契约',
    type: 'number',
    default: 10,
    min: 1,
    max: 10,
    unit: '个',
    level: 'locked',
    source_kind: 'contract',
    contract_max: 10,
    runtime_state: 'display_only',
    lock_reason: 'contract',
    source: 'apps/api/src/plot/plot-owner.service.ts'
  },
  {
    key: 'character.avatar_max_mb',
    category: 'character',
    label: '角色头像上限',
    description: '单个角色头像文件大小上限',
    impact: '调大增加存储与传输成本',
    type: 'number',
    default: 1,
    min: 1,
    max: 10,
    unit: 'MB',
    level: 'advanced',
    source_kind: 'service',
    hard_max: 10,
    runtime_state: 'pending_wire',
    source: 'apps/api/src/character/character-avatar.service.ts'
  },
  {
    key: 'character.scan_batch_size',
    category: 'character',
    label: '角色扫描批大小',
    description: '角色档案扫描每批处理条数',
    impact: '调大增加内存占用与单批失败面',
    type: 'number',
    default: 50,
    min: 1,
    max: 50,
    unit: '条',
    level: 'locked',
    source_kind: 'service',
    runtime_state: 'display_only',
    lock_reason: 'cost',
    source: 'apps/api/src/character/character-scan.service.ts'
  },
  {
    key: 'character.scan_excerpt_max',
    category: 'character',
    label: '角色扫描摘录长度',
    description: '角色扫描带入的正文摘录长度',
    impact: '调大增加扫描上下文与模型成本',
    type: 'number',
    default: 120,
    min: 1,
    max: 120,
    unit: '字',
    level: 'locked',
    source_kind: 'service',
    runtime_state: 'display_only',
    lock_reason: 'cost',
    source: 'apps/api/src/character/character-scan.service.ts'
  },

  // ── §3.4 剧情、协同与导入（8 项） ──
  {
    key: 'plot.chat_room_max_per_work',
    category: 'plot',
    label: '单作品聊天室上限',
    description: '单个作品可创建的聊天室数上限',
    impact: '契约锁定，调大需先改契约常量',
    type: 'number',
    default: 10,
    min: 1,
    max: 10,
    unit: '个',
    level: 'locked',
    source_kind: 'contract',
    contract_max: 10,
    runtime_state: 'display_only',
    lock_reason: 'contract',
    source: 'packages/contracts/src/chat-room.ts'
  },
  {
    key: 'plot.collab_max_citations',
    category: 'plot',
    label: '协同引用上限',
    description: '协同结果最多携带的引用条数',
    impact: '调大增加上下文与渲染长度',
    type: 'number',
    default: 8,
    min: 1,
    max: 50,
    unit: '条',
    level: 'advanced',
    source_kind: 'env',
    runtime_state: 'pending_wire',
    source: 'apps/api/src/config/env.ts'
  },
  {
    key: 'plot.collab_archive_max_attempts',
    category: 'plot',
    label: '归档任务重试上限',
    description: '协同归档任务的最大重试次数',
    impact: '调大拉长失败重试窗口并增加成本',
    type: 'number',
    default: 5,
    min: 1,
    max: 5,
    unit: '次',
    level: 'locked',
    source_kind: 'env',
    runtime_state: 'display_only',
    lock_reason: 'cost',
    source: 'apps/api/src/config/env.ts'
  },
  {
    key: 'plot.derivation_preview_poll_limit',
    category: 'plot',
    label: '推衍预览轮询上限',
    description: '剧情推衍预览的最大轮询次数',
    impact: '调大等待更久、请求更多',
    type: 'number',
    default: 40,
    min: 5,
    max: 200,
    unit: '次',
    level: 'advanced',
    source_kind: 'ui',
    runtime_state: 'pending_wire',
    source: 'apps/web/src/plot/plot-derivation-panel.tsx'
  },
  {
    key: 'plot.generation_preview_poll_limit',
    category: 'plot',
    label: '自动建树轮询上限',
    description: '自动建树预览的最大轮询次数',
    impact: '调大等待更久、请求更多',
    type: 'number',
    default: 30,
    min: 5,
    max: 200,
    unit: '次',
    level: 'advanced',
    source_kind: 'ui',
    runtime_state: 'pending_wire',
    source: 'apps/web/src/plot/plot-generation-preview.tsx'
  },
  {
    key: 'plot.zoom_max',
    category: 'plot',
    label: '剧情画布最大缩放',
    description: '剧情画布允许的最大缩放倍数',
    impact: '调大可能让节点超出可视区',
    type: 'number',
    default: 2,
    min: 1,
    max: 5,
    unit: '倍',
    level: 'advanced',
    source_kind: 'ui',
    runtime_state: 'pending_wire',
    source: 'apps/web/src/character/character-workspace.tsx'
  },
  {
    key: 'writing.work_upload_max_mb',
    category: 'plot',
    label: '作品导入单文件上限',
    description: '作品导入时单文件大小上限',
    impact: '调大增加解析内存与超时风险',
    type: 'number',
    default: 5,
    min: 1,
    max: 5,
    unit: 'MB',
    level: 'locked',
    source_kind: 'service',
    runtime_state: 'display_only',
    lock_reason: 'security',
    source: 'apps/api/src/writing/work-upload.validator.ts'
  },
  {
    key: 'writing.work_upload_file_count_max',
    category: 'plot',
    label: '作品导入文件数上限',
    description: '作品导入时单次文件数上限',
    impact: '调大压垮解析队列与内存',
    type: 'number',
    default: 10,
    min: 1,
    max: 10,
    unit: '个',
    level: 'locked',
    source_kind: 'service',
    runtime_state: 'display_only',
    lock_reason: 'security',
    source: 'apps/api/src/writing/work.controller.ts'
  },

  // ── §3.5 智能体与生成（6 项） ──
  {
    key: 'ai.agent_version_max',
    category: 'ai',
    label: '智能体版本保留数',
    description: '每个智能体保留的历史版本数',
    impact: '调大占用更多存储',
    type: 'number',
    default: 50,
    min: 5,
    max: 500,
    unit: '个',
    level: 'advanced',
    source_kind: 'service',
    hard_max: 500,
    runtime_state: 'pending_wire',
    source: 'apps/api/src/agent/agent-version.service.ts'
  },
  {
    key: 'ai.workflow_version_max',
    category: 'ai',
    label: '工作流版本保留数',
    description: '每个工作流保留的历史版本数',
    impact: '契约锁定，调大需先改契约常量',
    type: 'number',
    default: 50,
    min: 1,
    max: 50,
    unit: '个',
    level: 'locked',
    source_kind: 'contract',
    contract_max: 50,
    runtime_state: 'display_only',
    lock_reason: 'contract',
    source: 'packages/contracts/src/workflow.ts'
  },
  {
    key: 'ai.flow_total_steps',
    category: 'ai',
    label: '工作流进度总步数',
    description: '工作流进度条展示的总步数',
    impact: '与流程定义绑定，改动会使进度失真',
    type: 'number',
    default: 11,
    min: 1,
    max: 11,
    unit: '步',
    level: 'locked',
    source_kind: 'service',
    runtime_state: 'display_only',
    lock_reason: 'contract',
    source: 'apps/api/src/agent/flow-progress.service.ts'
  },
  {
    key: 'ai.embedding_dim',
    category: 'ai',
    label: '嵌入维度',
    description: '知识库向量嵌入维度',
    impact: '与嵌入模型绑定，改动会使存量向量失效',
    type: 'number',
    default: 1024,
    min: 1,
    max: 1024,
    unit: '维',
    level: 'locked',
    source_kind: 'env',
    runtime_state: 'display_only',
    lock_reason: 'contract',
    source: 'apps/api/src/config/env.ts'
  },
  {
    key: 'ai.collab_http_timeout_ms',
    category: 'ai',
    label: '协同 HTTP 超时',
    description: '调用外部协同服务的 HTTP 超时',
    impact: '调大拖长失败等待并占用连接',
    type: 'number',
    default: 120000,
    min: 1,
    max: 120000,
    unit: '毫秒',
    level: 'locked',
    source_kind: 'env',
    runtime_state: 'display_only',
    lock_reason: 'cost',
    source: 'apps/api/src/config/env.ts'
  },
  {
    key: 'ai.session_ttl_seconds',
    category: 'ai',
    label: '登录会话有效期',
    description: '登录会话的有效期',
    impact: '安全参数，调大增加会话被盗用风险',
    type: 'number',
    default: 604800,
    min: 1,
    max: 604800,
    unit: '秒',
    level: 'locked',
    source_kind: 'env',
    runtime_state: 'display_only',
    lock_reason: 'security',
    source: 'apps/api/src/config/env.ts'
  },

  // ── §3.7 界面与体验（9 项） ──
  {
    key: 'interface.sidebar_default_expanded',
    category: 'interface',
    label: '侧栏默认展开',
    description: '进入模块时侧栏是否默认展开',
    impact: '影响首屏可用宽度与导航步数',
    type: 'boolean',
    default: false,
    level: 'basic',
    source_kind: 'ui',
    runtime_state: 'active',
    source: 'apps/web/src/layout/module-layout.tsx'
  },
  {
    key: 'interface.reduce_motion',
    category: 'interface',
    label: '减弱动效',
    description: '关闭过渡与动画，适合长时间写作',
    impact: '开启后更省心，但少了操作反馈',
    type: 'boolean',
    default: false,
    level: 'basic',
    source_kind: 'ui',
    runtime_state: 'active',
    source: 'apps/web/src/app.tsx'
  },
  {
    key: 'interface.knowledge_search_debounce_ms',
    category: 'interface',
    label: '知识搜索防抖',
    description: '知识搜索输入防抖时长',
    impact: '调小更跟手但请求更多',
    type: 'number',
    default: 300,
    min: 0,
    max: 2000,
    unit: '毫秒',
    level: 'basic',
    source_kind: 'ui',
    runtime_state: 'active',
    source: 'apps/web/src/knowledge/knowledge-drawer.tsx'
  },
  {
    key: 'interface.knowledge_drawer_default_width',
    category: 'interface',
    label: '知识抽屉默认宽度',
    description: '知识抽屉打开时的默认宽度',
    impact: '过宽挤压正文，过窄信息密度低',
    type: 'number',
    default: 380,
    min: 360,
    max: 420,
    unit: '像素',
    level: 'basic',
    source_kind: 'ui',
    runtime_state: 'active',
    source: 'apps/web/src/knowledge/knowledge-drawer.tsx'
  },
  {
    key: 'interface.knowledge_drawer_min_width',
    category: 'interface',
    label: '知识抽屉最小宽度',
    description: '知识抽屉可拖拽的最小宽度',
    impact: '几何约束，改动会破坏抽屉布局',
    type: 'number',
    default: 360,
    min: 1,
    max: 360,
    unit: '像素',
    level: 'locked',
    source_kind: 'ui',
    runtime_state: 'display_only',
    lock_reason: 'geometry',
    source: 'apps/web/src/knowledge/knowledge-drawer.tsx'
  },
  {
    key: 'interface.knowledge_drawer_max_width',
    category: 'interface',
    label: '知识抽屉最大宽度',
    description: '知识抽屉可拖拽的最大宽度',
    impact: '几何约束，改动会破坏抽屉布局',
    type: 'number',
    default: 420,
    min: 1,
    max: 420,
    unit: '像素',
    level: 'locked',
    source_kind: 'ui',
    runtime_state: 'display_only',
    lock_reason: 'geometry',
    source: 'apps/web/src/knowledge/knowledge-drawer.tsx'
  },
  {
    key: 'interface.knowledge_highlight_ms',
    category: 'interface',
    label: '引用高亮时长',
    description: '引用成功后的高亮持续时长',
    impact: '视觉节奏，保持内建',
    type: 'number',
    default: 1800,
    min: 1,
    max: 1800,
    unit: '毫秒',
    level: 'locked',
    source_kind: 'ui',
    runtime_state: 'display_only',
    lock_reason: 'geometry',
    source: 'apps/web/src/knowledge/knowledge-drawer.tsx'
  },
  {
    key: 'interface.character_compact_max_width',
    category: 'interface',
    label: '角色紧凑布局断点',
    description: '角色列表切换为紧凑布局的视口宽度',
    impact: '几何约束，改动会切换布局形态',
    type: 'number',
    default: 767,
    min: 1,
    max: 767,
    unit: '像素',
    level: 'locked',
    source_kind: 'ui',
    runtime_state: 'display_only',
    lock_reason: 'geometry',
    source: 'apps/web/src/character/character-list.tsx'
  },
  {
    key: 'interface.plot_node_geometry',
    category: 'interface',
    label: '剧情节点几何',
    description: '剧情节点尺寸与画布间距',
    impact: '几何约束，改动会影响坐标与布局',
    type: 'string',
    default: '200×88 / 260×120',
    unit: '像素',
    level: 'locked',
    source_kind: 'ui',
    runtime_state: 'display_only',
    lock_reason: 'geometry',
    source: 'apps/web/src/plot/plot-layout.ts'
  },

  // ── §3.9 第二轮补漏（9 项） ──
  {
    key: 'writing.entry_text_max',
    category: 'writing',
    label: '知识录入正文上限',
    description: '知识录入表单正文字数上限',
    impact: '调大需同步前端校验与提示',
    type: 'number',
    default: 20000,
    min: 1000,
    max: 20000000,
    unit: '字',
    level: 'advanced',
    source_kind: 'ui',
    runtime_state: 'pending_wire',
    source: 'apps/web/src/knowledge/entry-create.tsx'
  },
  {
    key: 'writing.outline_summary_max',
    category: 'writing',
    label: '大纲摘要上限',
    description: '大纲摘要表单字数上限',
    impact: '过大影响编辑与保存性能',
    type: 'number',
    default: 20000,
    min: 1000,
    max: 1000000,
    unit: '字',
    level: 'advanced',
    source_kind: 'ui',
    runtime_state: 'pending_wire',
    source: 'apps/web/src/knowledge/outline-editor.tsx'
  },
  {
    key: 'knowledge.chunk_size',
    category: 'knowledge',
    label: '分块单块大小',
    description: '解析分块后单个块的目标字数',
    impact: '与分块阈值成对，过大可能超上下文',
    type: 'number',
    default: 3000,
    min: 500,
    max: 16000,
    unit: '字',
    level: 'advanced',
    source_kind: 'service',
    hard_max: 16000,
    runtime_state: 'pending_wire',
    source: 'apps/api/src/knowledge/knowledge-parser.service.ts'
  },
  {
    key: 'character.import_max_mb',
    category: 'character',
    label: '角色包导入上限',
    description: '角色包导入单文件大小上限',
    impact: '调大增加解析内存与失败面',
    type: 'number',
    default: 5,
    min: 1,
    max: 50,
    unit: 'MB',
    level: 'advanced',
    source_kind: 'ui',
    runtime_state: 'pending_wire',
    source: 'apps/web/src/character/character-toolbar.tsx'
  },
  {
    key: 'interface.toast_duration_ms',
    category: 'interface',
    label: '轻提示停留时长',
    description: '轻提示（Toast）自动消失前的停留时长',
    impact: '过短看不清，过长遮挡操作',
    type: 'number',
    default: 2200,
    min: 800,
    max: 10000,
    unit: '毫秒',
    level: 'basic',
    source_kind: 'ui',
    runtime_state: 'active',
    source: 'apps/web/src/editor/lib/toast.ts'
  },
  {
    key: 'interface.character_zoom_max',
    category: 'interface',
    label: '角色画布最大缩放',
    description: '角色关系画布允许的最大缩放倍数',
    impact: '调大可能让节点超出可视区',
    type: 'number',
    default: 2,
    min: 1,
    max: 5,
    unit: '倍',
    level: 'advanced',
    source_kind: 'ui',
    runtime_state: 'pending_wire',
    source: 'apps/web/src/character/character-workspace.tsx'
  },
  {
    key: 'interface.agent_page_size',
    category: 'interface',
    label: '智能体列表每页条数',
    description: '智能体列表每页展示条数',
    impact: '过大首屏变慢',
    type: 'number',
    default: 10,
    min: 5,
    max: 100,
    unit: '条',
    level: 'advanced',
    source_kind: 'ui',
    runtime_state: 'pending_wire',
    source: 'apps/web/src/agent/agents-page.tsx'
  },
  {
    key: 'interface.ai_task_page_size',
    category: 'interface',
    label: 'AI 任务面板每页条数',
    description: 'AI 任务面板每页展示条数',
    impact: '过大增加轮询与渲染负担',
    type: 'number',
    default: 50,
    min: 10,
    max: 200,
    unit: '条',
    level: 'advanced',
    source_kind: 'ui',
    runtime_state: 'pending_wire',
    source: 'apps/web/src/ai/ai-task-panel.tsx'
  },
  {
    key: 'interface.knowledge_list_limit',
    category: 'interface',
    label: '知识列表单次条数',
    description: '知识抽屉/管理页单次列表条数',
    impact: '过大影响抽屉滚动性能',
    type: 'number',
    default: 50,
    min: 10,
    max: 200,
    unit: '条',
    level: 'advanced',
    source_kind: 'ui',
    runtime_state: 'pending_wire',
    source: 'apps/web/src/knowledge/knowledge-drawer.tsx'
  }
] as const satisfies readonly FeatureSettingDefinition[];

export type FeatureSettingDefinitionInput = (typeof FEATURE_SETTINGS)[number];
/** 65 个稳定键的字面量联合，供服务与前端做编译期校验 */
export type FeatureSettingKey = FeatureSettingDefinitionInput['key'];

export const FEATURE_SETTINGS_BY_KEY: ReadonlyMap<string, FeatureSettingDefinition> = new Map(
  FEATURE_SETTINGS.map((definition) => [definition.key, definition as FeatureSettingDefinition])
);

export function getFeatureSettingDefinition(key: string): FeatureSettingDefinition | undefined {
  return FEATURE_SETTINGS_BY_KEY.get(key);
}

// ───────────────────────────── 不变量校验 ─────────────────────────────

function isNumericDefinition(definition: FeatureSettingDefinition): boolean {
  return definition.type === 'number';
}

/**
 * 校验注册表不变量（技术方案 §3.2）。
 * 返回错误列表；空数组表示通过。启动时调用并失败即终止，避免把错误配置带上线。
 */
export function validateFeatureSettingRegistry(
  registry: readonly FeatureSettingDefinition[] = FEATURE_SETTINGS as readonly FeatureSettingDefinition[]
): string[] {
  const errors: string[] = [];
  if (registry.length !== FEATURE_SETTING_COUNTS.total) {
    errors.push(`注册表应为 ${FEATURE_SETTING_COUNTS.total} 项，实际 ${registry.length} 项`);
  }

  const levelCounts: Record<FeatureSettingLevel, number> = { basic: 0, advanced: 0, locked: 0 };
  const categoryCounts: Record<FeatureSettingCategory, number> = {
    writing: 0,
    knowledge: 0,
    character: 0,
    plot: 0,
    ai: 0,
    interface: 0
  };
  const seen = new Set<string>();

  for (const definition of registry) {
    const { key } = definition;
    if (!KEY_PATTERN.test(key)) errors.push(`键名不符合「域.名称」小写蛇形规范：${key}`);
    if (seen.has(key)) errors.push(`键名重复：${key}`);
    seen.add(key);

    if (!FEATURE_SETTING_CATEGORIES.includes(definition.category)) {
      errors.push(`分类非法：${key}`);
    } else {
      categoryCounts[definition.category] += 1;
    }
    if (!FEATURE_SETTING_LEVELS.includes(definition.level)) {
      errors.push(`等级非法：${key}`);
    } else {
      levelCounts[definition.level] += 1;
    }
    if (!FEATURE_SETTING_SOURCE_KINDS.includes(definition.source_kind)) {
      errors.push(`source_kind 非法：${key}`);
    }
    if (!FEATURE_SETTING_RUNTIME_STATES.includes(definition.runtime_state)) {
      errors.push(`runtime_state 非法：${key}`);
    }
    if (!definition.label?.trim()) errors.push(`缺少中文名：${key}`);
    if (!definition.description?.trim()) errors.push(`缺少影响说明：${key}`);
    if (!definition.impact?.trim()) errors.push(`缺少调整后果：${key}`);
    if (!definition.source?.trim()) errors.push(`缺少来源：${key}`);

    // 默认值类型与范围
    if (definition.type === 'number') {
      if (typeof definition.default !== 'number' || !Number.isFinite(definition.default)) {
        errors.push(`默认值应为数字：${key}`);
      } else {
        if (definition.min !== undefined && definition.default < definition.min) {
          errors.push(`默认值低于 min：${key}`);
        }
        if (definition.max !== undefined && definition.default > definition.max) {
          errors.push(`默认值高于 max：${key}`);
        }
      }
      if (definition.min !== undefined && definition.max !== undefined && definition.min > definition.max) {
        errors.push(`min 大于 max：${key}`);
      }
    } else if (definition.type === 'boolean') {
      if (typeof definition.default !== 'boolean') errors.push(`默认值应为布尔：${key}`);
      if (definition.min !== undefined || definition.max !== undefined) errors.push(`布尔项不得有 min/max：${key}`);
    } else if (definition.type === 'string') {
      if (typeof definition.default !== 'string') errors.push(`默认值应为字符串：${key}`);
      if (definition.min !== undefined || definition.max !== undefined) errors.push(`字符串项不得有 min/max：${key}`);
    } else {
      errors.push(`类型非法：${key}`);
    }

    // 契约项必须锁定
    if (definition.source_kind === 'contract' && definition.level !== 'locked') {
      errors.push(`契约项必须锁定：${key}`);
    }
    if (definition.contract_max !== undefined) {
      if (definition.level !== 'locked') errors.push(`有 contract_max 必须锁定：${key}`);
      if (!isNumericDefinition(definition)) errors.push(`contract_max 仅用于数字项：${key}`);
      if (definition.max !== undefined && definition.contract_max > definition.max) {
        errors.push(`contract_max 大于 max：${key}`);
      }
      if (typeof definition.default === 'number' && definition.default > definition.contract_max) {
        errors.push(`默认值大于 contract_max：${key}`);
      }
    }

    // 高级项：必须有 runtime_state、不得有 contract_max
    if (definition.level === 'advanced') {
      if (definition.contract_max !== undefined) errors.push(`高级项不得有 contract_max：${key}`);
      if (definition.runtime_state === 'display_only') errors.push(`高级项不得为 display_only：${key}`);
    } else if (definition.level === 'basic') {
      if (definition.runtime_state !== 'active') errors.push(`基础项运行时状态应为 active：${key}`);
    } else if (definition.level === 'locked') {
      if (definition.runtime_state === 'active') errors.push(`锁定项不得为 active：${key}`);
    }

    // 锁定原因：锁定项必填，非锁定项不填
    if (definition.level === 'locked') {
      if (!definition.lock_reason) {
        errors.push(`锁定项缺少锁定原因：${key}`);
      } else if (!FEATURE_SETTING_LOCK_REASONS.includes(definition.lock_reason)) {
        errors.push(`锁定原因非法：${key}`);
      }
    } else if (definition.lock_reason) {
      errors.push(`非锁定项不得有锁定原因：${key}`);
    }

    // 容量硬顶：仅数字、必须 <= max、>= default
    if (definition.hard_max !== undefined) {
      if (!isNumericDefinition(definition)) errors.push(`hard_max 仅用于数字项：${key}`);
      if (definition.level !== 'advanced') errors.push(`hard_max 仅用于高级项：${key}`);
      if (definition.max === undefined) errors.push(`有 hard_max 必须声明 max：${key}`);
      if (definition.max !== undefined && definition.hard_max > definition.max) {
        errors.push(`hard_max 大于 max：${key}`);
      }
      if (typeof definition.default === 'number' && definition.hard_max < definition.default) {
        errors.push(`hard_max 小于默认值：${key}`);
      }
    }
  }

  // 等级与分类计数必须与设计稿一致
  for (const level of FEATURE_SETTING_LEVELS) {
    const expected = FEATURE_SETTING_COUNTS[level];
    if (levelCounts[level] !== expected) {
      errors.push(`${level} 项应为 ${expected}，实际 ${levelCounts[level]}`);
    }
  }
  for (const category of FEATURE_SETTING_CATEGORIES) {
    const expected = FEATURE_SETTING_CATEGORY_COUNTS[category];
    if (categoryCounts[category] !== expected) {
      errors.push(`${category} 分类应为 ${expected} 项，实际 ${categoryCounts[category]}`);
    }
  }

  // 6 个契约锁定项：存在、锁定、带 contract_max
  for (const key of CONTRACT_LOCKED_KEYS) {
    const definition = registry.find((item) => item.key === key);
    if (!definition) {
      errors.push(`缺少契约锁定项：${key}`);
      continue;
    }
    if (definition.level !== 'locked') errors.push(`契约项必须锁定：${key}`);
    if (definition.source_kind !== 'contract') errors.push(`契约项来源应为 contract：${key}`);
    if (definition.contract_max === undefined) errors.push(`契约项缺少 contract_max：${key}`);
  }

  // 成对约束（设计稿 §3.8 高级模式规则 3）
  const listDefault = registry.find((item) => item.key === 'character.list_default_limit');
  const listMax = registry.find((item) => item.key === 'character.list_max_limit');
  if (listDefault && listMax && typeof listDefault.default === 'number' && typeof listMax.default === 'number') {
    if (listMax.default < listDefault.default) errors.push('角色列表上限不得小于默认值');
  }
  const autoThreshold = registry.find((item) => item.key === 'knowledge.confidence_auto_threshold');
  const confirmThreshold = registry.find((item) => item.key === 'knowledge.confidence_confirm_threshold');
  if (
    autoThreshold &&
    confirmThreshold &&
    typeof autoThreshold.default === 'number' &&
    typeof confirmThreshold.default === 'number' &&
    autoThreshold.default <= confirmThreshold.default
  ) {
    errors.push('自动采纳阈值必须大于待确认阈值');
  }

  return errors;
}

/** 启动断言：不变量不通过即抛错，避免错误注册表上线 */
export function assertFeatureSettingRegistry(
  registry: readonly FeatureSettingDefinition[] = FEATURE_SETTINGS as readonly FeatureSettingDefinition[]
): void {
  const errors = validateFeatureSettingRegistry(registry);
  if (errors.length > 0) {
    throw new Error(`功能设置注册表不变量校验失败：\n- ${errors.join('\n- ')}`);
  }
}

// ───────────────────────────── 设置 API 契约（技术方案 §五） ─────────────────────────────

/** 业务错误码；HTTP 状态由服务层决定（409 只读/未接线/需确认，422 未知/非法） */
export const FEATURE_SETTING_ERROR_CODES = {
  UNKNOWN: 'FEATURE_SETTING_UNKNOWN',
  READONLY: 'FEATURE_SETTING_READONLY',
  NOT_WIRED: 'FEATURE_SETTING_NOT_WIRED',
  ADVANCED_REQUIRED: 'FEATURE_SETTING_ADVANCED_REQUIRED',
  INVALID: 'FEATURE_SETTING_INVALID'
} as const;
export type FeatureSettingErrorCode = (typeof FEATURE_SETTING_ERROR_CODES)[keyof typeof FEATURE_SETTING_ERROR_CODES];

/** 字符串类设置只接受长度上限，避免把大文本塞进 site_config */
export const FEATURE_SETTING_STRING_MAX = 200;
/** 单次 PUT 键数上限：注册表最大 65 项 */
export const FEATURE_SETTING_PAYLOAD_MAX_KEYS = 65;

export const featureSettingValueSchema = z.union([
  z.number().finite(),
  z.boolean(),
  z.string().max(FEATURE_SETTING_STRING_MAX)
]);
export type FeatureSettingSchemaValue = z.infer<typeof featureSettingValueSchema>;

/** GET 返回的单条定义 + 当前生效值（前端不内置清单，直接渲染） */
export const featureSettingItemSchema = z.object({
  key: z.string(),
  label: z.string(),
  description: z.string(),
  impact: z.string(),
  type: z.enum(FEATURE_SETTING_TYPES),
  default: featureSettingValueSchema,
  min: z.number().optional(),
  max: z.number().optional(),
  unit: z.string().optional(),
  level: z.enum(FEATURE_SETTING_LEVELS),
  source_kind: z.enum(FEATURE_SETTING_SOURCE_KINDS),
  contract_max: z.number().optional(),
  hard_max: z.number().optional(),
  runtime_state: z.enum(FEATURE_SETTING_RUNTIME_STATES),
  lock_reason: z.enum(FEATURE_SETTING_LOCK_REASONS).optional(),
  source: z.string(),
  /** 当前生效值（默认 + 覆盖，已按 hard_max 钳制） */
  value: featureSettingValueSchema,
  /** 是否被作者覆盖 */
  overridden: z.boolean()
});
export type FeatureSettingItem = z.infer<typeof featureSettingItemSchema>;

export const featureSettingsCategorySchema = z.object({
  key: z.enum(FEATURE_SETTING_CATEGORIES),
  label: z.string(),
  items: z.array(featureSettingItemSchema)
});
export type FeatureSettingsCategory = z.infer<typeof featureSettingsCategorySchema>;

/** GET/PUT/DELETE 统一返回注册表分类 + 生效值 + 覆盖值 */
export const featureSettingsSnapshotSchema = z.object({
  categories: z.array(featureSettingsCategorySchema),
  values: z.record(featureSettingValueSchema),
  overrides: z.record(featureSettingValueSchema)
});
export type FeatureSettingsSnapshot = z.infer<typeof featureSettingsSnapshotSchema>;

/** PUT：values 为待写入覆盖值；advanced=true 表示已在高风险二次确认后提交 */
export const updateFeatureSettingsRequestSchema = z
  .object({
    values: z.record(featureSettingValueSchema),
    advanced: z.boolean().optional()
  })
  .strict()
  .refine((input) => Object.keys(input.values).length > 0, { message: '至少提供一项设置' })
  .refine((input) => Object.keys(input.values).length <= FEATURE_SETTING_PAYLOAD_MAX_KEYS, {
    message: `单次最多提交 ${FEATURE_SETTING_PAYLOAD_MAX_KEYS} 项`
  });
export type UpdateFeatureSettingsRequest = z.infer<typeof updateFeatureSettingsRequestSchema>;
