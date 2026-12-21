import { z } from 'zod';

// ============================================================================
// M3c-3 知识库契约（v1.1 双层库口径）
//
// 本文件对应 F2 §3.1~§3.5、§4.8、§5.6：
//   - 枚举与关键结构（§3.2）
//   - 实体与受控字段（§3.3）
//   - 请求 Schema（§3.4）
//   - 结构化结果 discriminated union（§3.5）
//   - 错误码约定（§4.8，T04）
//   - 游标编码纯函数（§5.6，T04）
//
// 兼容性说明：旧一代单表口径（12 端点、preview/commit 两段式）的导出符号被
// 旧前端（apps/web/src/knowledge/knowledge-client.ts）与旧 service
// （apps/api/src/knowledge/knowledge.controller.ts）引用。按用户决策保留旧
// 端点为兼容别名一个版本——契约层旧符号与新符号语义冲突的，保留旧符号并以
// `@deprecated` 标注、导出名不变，同时新增 v1.1 符号。
// ============================================================================

// ───────────────────────────── 基础复用 ─────────────────────────────

const id = z.string().uuid();
const timestamp = z.string().datetime();

// 字段长度上限（与 DB 一致，前端计数器保持一致，见 §3.5）
export const KNOWLEDGE_TITLE_MAX = 200;
export const KNOWLEDGE_SECTION_CONTENT_MAX = 20_000;
export const KNOWLEDGE_POINT_MAX = 200;
export const KNOWLEDGE_TAG_NAME_MAX = 40;
export const KNOWLEDGE_TAG_COUNT_MAX = 20;
export const KNOWLEDGE_EXCERPT_MAX = 160;
export const KNOWLEDGE_KEYWORD_MAX = 80;
export const KNOWLEDGE_TEXT_MAX_CHARS = 20_000_000; // 创建 text 上限 20 MB 字符
export const KNOWLEDGE_REF_TARGET_MAX = 50; // 批量引用上限
export const KNOWLEDGE_LINK_MAX = 50; // 关联列表上限
// W18 T04 列表可扫读：服务端预览行上限 / 单行长度 / 长期未引用降权天数
export const KNOWLEDGE_PREVIEW_LINE_MAX = 3;
export const KNOWLEDGE_PREVIEW_LINE_LENGTH_MAX = 120;
export const KNOWLEDGE_STALE_DAYS = 90;

// ───────────────────────────── 枚举（§3.2） ─────────────────────────────

// 查询串布尔 coerce：?favorite=true / ?deleted=false 传的是字符串，
// 需显式映射 "true"→true、"false"→false，避免 Boolean("false")===true 陷阱。
// 布尔值原样透传，其余（含 undefined）交给内层 schema 判定。
const coerceQueryBoolean = (value: unknown) => {
  if (value === 'true') return true;
  if (value === 'false') return false;
  return value;
};

// 库作用域：全局库 / 作品库
export const knowledgeScopeSchema = z.enum(['global', 'work']);
export type KnowledgeScope = z.infer<typeof knowledgeScopeSchema>;

// ── W18 T06 可见性（知识库强化设计-P1P2 §四） ──
// visibility='global'（默认）：进全局库与全局推荐/注入候选；
// visibility='work'：作品私有，只有 home_work_id 对应作品可见，不可被其他作品引用。
export const knowledgeVisibilitySchema = z.enum(['global', 'work']);
export type KnowledgeVisibility = z.infer<typeof knowledgeVisibilitySchema>;

// 条目类型：核心 5 类 + 扩展 6 类，共 11 类（06-设计更新 §2.1）
export const KNOWLEDGE_ENTRY_TYPES = [
  'article',
  'paper',
  'novel',
  'inspiration',
  'setting',
  'character',
  'plot_template',
  'reference_work',
  'technique',
  'reader_feedback',
  'timeline'
] as const;

export const knowledgeEntryTypeSchema = z.enum(KNOWLEDGE_ENTRY_TYPES);
export type KnowledgeEntryType = z.infer<typeof knowledgeEntryTypeSchema>;

// ── R11 类型分组单一来源（06-设计更新 §2.1 / §6.4） ──
// 创建、改判、筛选三处入口共用；核心 5 类在前，扩展 6 类按 P0→P2 排列。
// 枚举值来自 KNOWLEDGE_ENTRY_TYPES，中文标签集中定义于此（不硬编码于组件）。
export interface KnowledgeTypeGroup {
  key: 'core' | 'extension';
  title: string;
  priority?: 'P0' | 'P1' | 'P2';
  types: KnowledgeEntryType[];
}

export const KNOWLEDGE_TYPE_GROUPS: readonly KnowledgeTypeGroup[] = [
  { key: 'core', title: '核心类型', types: ['article', 'paper', 'novel', 'inspiration', 'setting'] },
  { key: 'extension', title: '扩展类型', priority: 'P0', types: ['character', 'plot_template'] },
  { key: 'extension', title: '扩展类型', priority: 'P1', types: ['reference_work', 'technique'] },
  { key: 'extension', title: '扩展类型', priority: 'P2', types: ['reader_feedback', 'timeline'] }
];

// 枚举值 → 中文标签（11 类全量，来源 KNOWLEDGE_ENTRY_TYPES）
export const KNOWLEDGE_TYPE_LABELS: Readonly<Record<KnowledgeEntryType, string>> = {
  article: '文章',
  paper: '论文',
  novel: '小说',
  inspiration: '灵感',
  setting: '设定集',
  character: '角色档案',
  plot_template: '情节模板',
  reference_work: '对标作品',
  technique: '写作技法',
  reader_feedback: '读者反馈',
  timeline: '时间线'
};

// 类型标签安全取值（未知/未映射值不抛错，回退枚举值本身）
export function knowledgeTypeLabel(type: string): string {
  return KNOWLEDGE_TYPE_LABELS[type as KnowledgeEntryType] ?? type;
}

// 类型判定来源：LLM 自动 / 手动 / 用户改判（06-设计更新 §5.4）
export const knowledgeTypeSourceSchema = z.enum(['auto', 'manual', 'user_override']);
export type KnowledgeTypeSource = z.infer<typeof knowledgeTypeSourceSchema>;

// 类型判定置信度（0–1，仅记录判定时刻值，供确认框与审计展示）
export const knowledgeTypeConfidenceSchema = z.number().min(0).max(1);
export type KnowledgeTypeConfidence = z.infer<typeof knowledgeTypeConfidenceSchema>;

// 结构化状态：pending | structuring | ready | failed
export const knowledgeStructureStatusSchema = z.enum(['pending', 'structuring', 'ready', 'failed']);
export type KnowledgeStructureStatus = z.infer<typeof knowledgeStructureStatusSchema>;

// 大纲状态：pending | ready | failed
export const knowledgeOutlineStatusSchema = z.enum(['pending', 'ready', 'failed']);
export type KnowledgeOutlineStatus = z.infer<typeof knowledgeOutlineStatusSchema>;

// 录入来源：manual | upload | markdown_import | backup | ref_copy | coze_import
// 补齐 coze_import，对齐 apps/api/src/database/knowledge-enums.ts
export const knowledgeOriginSchema = z.enum(['manual', 'upload', 'markdown_import', 'backup', 'ref_copy', 'coze_import']);
export type KnowledgeOrigin = z.infer<typeof knowledgeOriginSchema>;

// 引用状态：active | source_deleted | invalid
export const knowledgeRefStatusSchema = z.enum(['active', 'source_deleted', 'invalid']);
export type KnowledgeRefStatus = z.infer<typeof knowledgeRefStatusSchema>;

// 关联类型：manual | inspiration_auto
export const knowledgeLinkKindSchema = z.enum(['manual', 'inspiration_auto']);
export type KnowledgeLinkKind = z.infer<typeof knowledgeLinkKindSchema>;

// 冲突策略：overwrite | rename | skip
export const knowledgeConflictPolicySchema = z.enum(['overwrite', 'rename', 'skip']);
export type KnowledgeConflictPolicy = z.infer<typeof knowledgeConflictPolicySchema>;

// 检索时间字段：created_at | updated_at
export const knowledgeTimeFieldSchema = z.enum(['created_at', 'updated_at']);
export type KnowledgeTimeField = z.infer<typeof knowledgeTimeFieldSchema>;

// 条目视图：entry（全局/作品自有条目）| reference（作品库引用）
export const knowledgeEntryViewSchema = z.enum(['entry', 'reference']);
export type KnowledgeEntryView = z.infer<typeof knowledgeEntryViewSchema>;

// ───────────────────────────── 结构化结果（§3.5） ─────────────────────────────
// 全部 `.strict()`，未知字段拒绝；文本长度上限与 DB 一致。

const knowledgeParagraphSchema = z
  .object({
    order: z.number().int().positive(),
    content: z.string().max(KNOWLEDGE_SECTION_CONTENT_MAX),
    summary: z.string().max(KNOWLEDGE_SECTION_CONTENT_MAX).optional()
  })
  .strict();

// article：段落 + 核心观点 + 摘要 + 标签清单（06-设计更新 §3.2）
export const articleStructuredSchema = z
  .object({
    paragraphs: z.array(knowledgeParagraphSchema).max(100).default([]),
    key_points: z.array(z.string().trim().max(KNOWLEDGE_POINT_MAX)).min(3).max(8).default([]),
    summary: z.string().min(100).max(300),
    tag_list: z.array(z.string().trim().max(KNOWLEDGE_TAG_NAME_MAX)).max(KNOWLEDGE_TAG_COUNT_MAX).default([])
  })
  .strict();
// v1.1 类型名带 `Knowledge` 前缀：旧一代 `ArticleStructured` 等类型名保留旧形状（@deprecated），
// 避免与旧前端 / 旧 service 的 `import type { ArticleStructured }` 冲突。
export type KnowledgeArticleStructured = z.infer<typeof articleStructuredSchema>;

// setting：设定集复用文章结构（D05），另加选填 setting_items
export const settingStructuredSchema = articleStructuredSchema.extend({
  setting_items: z
    .array(
      z
        .object({
          name: z.string().trim().min(1).max(KNOWLEDGE_TITLE_MAX),
          content: z.string().max(KNOWLEDGE_SECTION_CONTENT_MAX),
          category: z.string().trim().max(KNOWLEDGE_TITLE_MAX).optional()
        })
        .strict()
    )
    .max(100)
    .optional()
});
export type SettingStructured = z.infer<typeof settingStructuredSchema>;

// paper：研究问题 / 方法 / 核心结论 / 局限 / 设计启发（06-设计更新 §3.2，keywords 已删除）
export const paperStructuredSchema = z
  .object({
    research_question: z.string().max(KNOWLEDGE_SECTION_CONTENT_MAX),
    research_method: z.string().max(KNOWLEDGE_SECTION_CONTENT_MAX),
    core_conclusion: z.string().max(KNOWLEDGE_SECTION_CONTENT_MAX),
    limitation: z.string().max(KNOWLEDGE_SECTION_CONTENT_MAX),
    design_insight: z.string().max(KNOWLEDGE_SECTION_CONTENT_MAX)
  })
  .strict();
export type KnowledgePaperStructured = z.infer<typeof paperStructuredSchema>;

// RA-4 T05：快照提升回写字段（linked_character_id 指向 knowledge_entries.id，entry_type='character'）。
// `.strict()` 下必须先声明可选字段，否则服务端回写 JSON 被拒绝（技术方案 §3.1 注意）。
export const novelCharacterSchema = z
  .object({
    name: z.string().trim().min(1).max(KNOWLEDGE_TITLE_MAX),
    description: z.string().max(KNOWLEDGE_SECTION_CONTENT_MAX),
    relationships: z.array(z.string().trim().min(1).max(KNOWLEDGE_TITLE_MAX)).max(100).optional(),
    linked_character_id: id.optional(),
    promoted_at: timestamp.optional()
  })
  .strict();
export type NovelCharacterSnapshot = z.infer<typeof novelCharacterSchema>;

const novelPlotLineSchema = z
  .object({
    type: z.enum(['main', 'branch', 'hidden']),
    summary: z.string().max(KNOWLEDGE_SECTION_CONTENT_MAX),
    key_events: z.array(z.string().max(KNOWLEDGE_SECTION_CONTENT_MAX)).max(50).optional()
  })
  .strict();

// novel：角色、情节脉络、叙事风格、世界设定（06-设计更新 §3.2；outline 不落地，见 §4.1）
export const novelStructuredSchema = z
  .object({
    characters: z.array(novelCharacterSchema).max(200).default([]),
    plot_lines: z.array(novelPlotLineSchema).max(100).default([]),
    narrative_style: z.array(z.string().trim().max(KNOWLEDGE_TITLE_MAX)).max(50).default([]),
    world_setting: z.string().max(KNOWLEDGE_SECTION_CONTENT_MAX)
  })
  .strict();
export type KnowledgeNovelStructured = z.infer<typeof novelStructuredSchema>;

// inspiration：碎片原文 + 补全文 + 关联条目 id（06-设计更新 §3.2；independent 已删除）
export const inspirationStructuredSchema = z
  .object({
    raw_text: z.string().max(KNOWLEDGE_SECTION_CONTENT_MAX),
    enriched_text: z.string().max(KNOWLEDGE_SECTION_CONTENT_MAX),
    related_ids: z.array(id).max(3).default([])
  })
  .strict();
export type KnowledgeInspirationStructured = z.infer<typeof inspirationStructuredSchema>;

// character：角色档案（P0；06-设计更新 §3.3）
export const characterStructuredSchema = z
  .object({
    name: z.string().trim().min(1).max(KNOWLEDGE_TITLE_MAX),
    identity: z.string().max(KNOWLEDGE_TITLE_MAX),
    personality: z.array(z.string().trim().max(KNOWLEDGE_POINT_MAX)).min(3).max(8),
    background: z.string().min(100).max(400),
    relationships: z
      .array(
        z
          .object({
            target: z.string().trim().min(1).max(KNOWLEDGE_TITLE_MAX),
            relation: z.string().trim().min(1).max(KNOWLEDGE_TITLE_MAX)
          })
          .strict()
      )
      .max(100)
      .default([]),
    speech_style: z.string().max(KNOWLEDGE_SECTION_CONTENT_MAX).optional(),
    arc: z.string().max(KNOWLEDGE_SECTION_CONTENT_MAX).optional(),
    abilities: z.array(z.string().trim().max(KNOWLEDGE_POINT_MAX)).max(20).optional(),
    appearance: z.string().max(KNOWLEDGE_SECTION_CONTENT_MAX).optional(),
    aliases: z.array(z.string().trim().max(KNOWLEDGE_TITLE_MAX)).max(20).optional(),
    key_quotes: z.array(z.string().max(KNOWLEDGE_SECTION_CONTENT_MAX)).max(5).optional(),
    notes: z.string().max(KNOWLEDGE_SECTION_CONTENT_MAX).optional()
  })
  .strict();
export type KnowledgeCharacterStructured = z.infer<typeof characterStructuredSchema>;

const plotTemplateBeatSchema = z
  .object({
    name: z.string().trim().min(1).max(KNOWLEDGE_TITLE_MAX),
    order: z.number().int().positive(),
    description: z.string().max(KNOWLEDGE_SECTION_CONTENT_MAX),
    purpose: z.string().max(KNOWLEDGE_TITLE_MAX).optional()
  })
  .strict();

// plot_template：情节模板（P0；06-设计更新 §3.3）
export const plotTemplateStructuredSchema = z
  .object({
    structure_name: z.string().trim().min(1).max(KNOWLEDGE_TITLE_MAX),
    description: z.string().max(KNOWLEDGE_SECTION_CONTENT_MAX),
    beats: z.array(plotTemplateBeatSchema).min(1).max(100),
    applicable_genres: z.array(z.string().trim().max(KNOWLEDGE_TITLE_MAX)).max(20).optional(),
    conflict_pattern: z.string().max(KNOWLEDGE_SECTION_CONTENT_MAX).optional(),
    example_usage: z.string().max(KNOWLEDGE_SECTION_CONTENT_MAX).optional()
  })
  .strict();
export type KnowledgePlotTemplateStructured = z.infer<typeof plotTemplateStructuredSchema>;

// reference_work：对标作品（P1；06-设计更新 §3.3）
export const referenceWorkStructuredSchema = z
  .object({
    work_title: z.string().trim().min(1).max(KNOWLEDGE_TITLE_MAX),
    genre: z.array(z.string().trim().max(KNOWLEDGE_TITLE_MAX)).max(20).optional(),
    strengths: z.array(z.string().trim().max(KNOWLEDGE_POINT_MAX)).max(50),
    weaknesses: z.array(z.string().trim().max(KNOWLEDGE_POINT_MAX)).max(50),
    key_techniques: z.array(z.string().trim().max(KNOWLEDGE_POINT_MAX)).max(50),
    takeaways: z.array(z.string().trim().max(KNOWLEDGE_POINT_MAX)).max(50),
    target_audience: z.string().max(KNOWLEDGE_TITLE_MAX).optional(),
    notes: z.string().max(KNOWLEDGE_SECTION_CONTENT_MAX).optional()
  })
  .strict();
export type KnowledgeReferenceWorkStructured = z.infer<typeof referenceWorkStructuredSchema>;

// technique：写作技法（P1；06-设计更新 §3.3）
export const techniqueStructuredSchema = z
  .object({
    technique_name: z.string().trim().min(1).max(KNOWLEDGE_TITLE_MAX),
    description: z.string().max(KNOWLEDGE_SECTION_CONTENT_MAX),
    steps: z.array(z.string().max(KNOWLEDGE_SECTION_CONTENT_MAX)).max(50),
    examples: z.array(z.string().max(KNOWLEDGE_SECTION_CONTENT_MAX)).max(50),
    common_mistakes: z.array(z.string().max(KNOWLEDGE_SECTION_CONTENT_MAX)).max(50),
    applicable_scenes: z.array(z.string().trim().max(KNOWLEDGE_TITLE_MAX)).max(20).optional()
  })
  .strict();
export type KnowledgeTechniqueStructured = z.infer<typeof techniqueStructuredSchema>;

// reader_feedback：读者反馈（P2；06-设计更新 §3.3）
export const readerFeedbackStructuredSchema = z
  .object({
    source: z.string().trim().min(1).max(KNOWLEDGE_TITLE_MAX),
    positive_points: z.array(z.string().max(KNOWLEDGE_SECTION_CONTENT_MAX)).max(50),
    negative_points: z.array(z.string().max(KNOWLEDGE_SECTION_CONTENT_MAX)).max(50),
    action_suggestions: z.array(z.string().max(KNOWLEDGE_SECTION_CONTENT_MAX)).max(50),
    data_insights: z.array(z.string().max(KNOWLEDGE_SECTION_CONTENT_MAX)).max(50).optional()
  })
  .strict();
export type KnowledgeReaderFeedbackStructured = z.infer<typeof readerFeedbackStructuredSchema>;

const timelineEventSchema = z
  .object({
    date_or_order: z.string().trim().min(1).max(KNOWLEDGE_TITLE_MAX),
    event: z.string().max(KNOWLEDGE_SECTION_CONTENT_MAX),
    importance: z.enum(['high', 'medium', 'low']).optional()
  })
  .strict();

// timeline：时间线（P2；06-设计更新 §3.3）
export const timelineStructuredSchema = z
  .object({
    title: z.string().trim().min(1).max(KNOWLEDGE_TITLE_MAX),
    events: z.array(timelineEventSchema).max(500),
    scope: z.enum(['story_world', 'creation', 'other'])
  })
  .strict();
export type KnowledgeTimelineStructured = z.infer<typeof timelineStructuredSchema>;

// 结构化结果整体：按 entry_type 判别（§3.5「用 z.discriminatedUnion('entry_type', [...])」）。
// 每个分支在纯结构基础上追加 `entry_type` 判别字段，全部 `.strict()`。
export const knowledgeStructuredSchema = z.discriminatedUnion('entry_type', [
  articleStructuredSchema.extend({ entry_type: z.literal('article') }).strict(),
  settingStructuredSchema.extend({ entry_type: z.literal('setting') }).strict(),
  paperStructuredSchema.extend({ entry_type: z.literal('paper') }).strict(),
  novelStructuredSchema.extend({ entry_type: z.literal('novel') }).strict(),
  inspirationStructuredSchema.extend({ entry_type: z.literal('inspiration') }).strict(),
  characterStructuredSchema.extend({ entry_type: z.literal('character') }).strict(),
  plotTemplateStructuredSchema.extend({ entry_type: z.literal('plot_template') }).strict(),
  referenceWorkStructuredSchema.extend({ entry_type: z.literal('reference_work') }).strict(),
  techniqueStructuredSchema.extend({ entry_type: z.literal('technique') }).strict(),
  readerFeedbackStructuredSchema.extend({ entry_type: z.literal('reader_feedback') }).strict(),
  timelineStructuredSchema.extend({ entry_type: z.literal('timeline') }).strict()
]);
export type KnowledgeEntryStructured = z.infer<typeof knowledgeStructuredSchema>;

// ───────────────────────────── 大纲（§3.5 末，独立于 structured） ─────────────────────────────

export const knowledgeOutlineChapterSchema = z
  .object({
    title: z.string().trim().min(1).max(KNOWLEDGE_TITLE_MAX),
    summary: z.string().max(KNOWLEDGE_SECTION_CONTENT_MAX)
  })
  .strict();

export const knowledgeOutlinePlotNodeSchema = z
  .object({
    title: z.string().trim().min(1).max(KNOWLEDGE_TITLE_MAX),
    summary: z.string().max(KNOWLEDGE_SECTION_CONTENT_MAX),
    chapter_index: z.number().int().nonnegative()
  })
  .strict();

export const knowledgeOutlineCharacterRelationSchema = z
  .object({
    source: z.string().trim().min(1).max(KNOWLEDGE_TITLE_MAX),
    target: z.string().trim().min(1).max(KNOWLEDGE_TITLE_MAX),
    relation: z.string().trim().max(KNOWLEDGE_TITLE_MAX)
  })
  .strict();

export const knowledgeOutlineStoryLineSchema = z
  .object({
    name: z.string().trim().min(1).max(KNOWLEDGE_TITLE_MAX),
    description: z.string().max(KNOWLEDGE_SECTION_CONTENT_MAX),
    chapter_indexes: z.array(z.number().int().nonnegative()).max(200).default([])
  })
  .strict();

// 四维大纲：章节、情节节点、人物关系、故事线
export const knowledgeOutlineSchema = z
  .object({
    chapters: z.array(knowledgeOutlineChapterSchema).max(500).default([]),
    plot_nodes: z.array(knowledgeOutlinePlotNodeSchema).max(500).default([]),
    character_relations: z.array(knowledgeOutlineCharacterRelationSchema).max(500).default([]),
    story_lines: z.array(knowledgeOutlineStoryLineSchema).max(20).default([])
  })
  .strict();
export type KnowledgeEntryOutline = z.infer<typeof knowledgeOutlineSchema>;

// ───────────────────────────── 实体（§3.3） ─────────────────────────────

const knowledgeTagNameSchema = z.string().trim().min(1).max(KNOWLEDGE_TAG_NAME_MAX);
// D-5 方案 C（标签双出参）：输入侧仍为 string[]，兼容展示名与 slug。
// 服务端统一按 tag-domain 的 tagSlug() 归一化后匹配既有标签（slug 命中优先于按输入新建）；
// 同一请求内归一化结果相同的多项视为同一标签，按首次出现顺序解析且只保留一条关联，
// 库内已有展示名不被输入值覆盖。因此只传展示名的旧调用行为不变。
const knowledgeTagsSchema = z.array(knowledgeTagNameSchema).max(KNOWLEDGE_TAG_COUNT_MAX);

// D-5 方案 C：条目响应保留 `tags: string[]`（展示名，旧调用方不变），另附 `tag_refs`
// 明确标签主键口径：slug 为 tagSlug() 归一化后的稳定键，scope/work_id 用于区分双域同名标签。
// tag_refs 与 tags 一一对应、同序（按 name 升序）；旧响应缺省该字段仍可解析。
export const knowledgeTagRefSchema = z
  .object({
    slug: z.string().trim().min(1).max(KNOWLEDGE_TAG_NAME_MAX),
    name: knowledgeTagNameSchema,
    scope: z.enum(['author', 'work']),
    work_id: id.nullable()
  })
  .strict();
export type KnowledgeTagRef = z.infer<typeof knowledgeTagRefSchema>;

// ── W18 T04 列表可扫读（知识库强化设计-P1P2 §三） ──
// preview 由服务端按 11 类条目计算，前端只渲染；flags 为状态簇。
// 两者均为可选字段：旧客户端忽略，服务端开关关闭时不输出。
export const knowledgeEntryFlagSchema = z.enum(['has_refs', 'stale', 'private', 'needs_review']);
export type KnowledgeEntryFlag = z.infer<typeof knowledgeEntryFlagSchema>;

export const knowledgeEntryPreviewSchema = z
  .object({
    type: knowledgeEntryTypeSchema,
    lines: z.array(z.string().max(KNOWLEDGE_PREVIEW_LINE_LENGTH_MAX)).max(KNOWLEDGE_PREVIEW_LINE_MAX),
    badge: z.string().max(KNOWLEDGE_TAG_NAME_MAX).optional()
  })
  .strict();
export type KnowledgeEntryPreview = z.infer<typeof knowledgeEntryPreviewSchema>;

// ── W18 T01 条目生命周期：合并建议（知识库强化设计-P1P2 §2.2） ──
// 只建议不自动合并：相似度任务落 knowledge_merge_suggestions，接受/忽略在 T02。
export const KNOWLEDGE_MERGE_THRESHOLD = 0.85; // 摘要/标题相似度阈值
export const KNOWLEDGE_MERGE_EXPIRES_DAYS = 30; // 建议有效期（天）

export const knowledgeMergeSuggestionStatusSchema = z.enum(['pending', 'accepted', 'ignored', 'expired']);
export type KnowledgeMergeSuggestionStatus = z.infer<typeof knowledgeMergeSuggestionStatusSchema>;

// 建议两端的条目引用（列表展示足够；详情由条目端点获取）
export const knowledgeMergeSuggestionEntrySchema = z
  .object({
    id,
    title: z.string().max(KNOWLEDGE_TITLE_MAX),
    entry_type: knowledgeEntryTypeSchema
  })
  .strict();
export type KnowledgeMergeSuggestionEntry = z.infer<typeof knowledgeMergeSuggestionEntrySchema>;

export const knowledgeMergeSuggestionSchema = z
  .object({
    id,
    // source：被合并（较新）；target：保留（较早）
    source: knowledgeMergeSuggestionEntrySchema,
    target: knowledgeMergeSuggestionEntrySchema,
    score: z.number().min(0).max(1),
    status: knowledgeMergeSuggestionStatusSchema,
    expires_at: timestamp,
    created_at: timestamp
  })
  .strict();
export type KnowledgeMergeSuggestion = z.infer<typeof knowledgeMergeSuggestionSchema>;

export const knowledgeMergeSuggestionListQuerySchema = z.object({
  status: knowledgeMergeSuggestionStatusSchema.optional(),
  limit: z.coerce.number().int().min(1).max(100).optional()
});
export type KnowledgeMergeSuggestionListQuery = z.infer<typeof knowledgeMergeSuggestionListQuerySchema>;

export const knowledgeMergeSuggestionListResponseSchema = z
  .object({
    items: z.array(knowledgeMergeSuggestionSchema),
    total: z.number().int().nonnegative()
  })
  .strict();
export type KnowledgeMergeSuggestionListResponse = z.infer<typeof knowledgeMergeSuggestionListResponseSchema>;

// 相似度任务：异步作业（kind=merge_scan），dry_run 只算不落库（迁移/灰度预检）
export const knowledgeMergeSuggestionScanRequestSchema = z
  .object({
    dry_run: z.boolean().optional()
  })
  .strict();
export type KnowledgeMergeSuggestionScanRequest = z.infer<typeof knowledgeMergeSuggestionScanRequestSchema>;

export const knowledgeMergeSuggestionScanResponseSchema = z
  .object({
    job_id: id
  })
  .strict();
export type KnowledgeMergeSuggestionScanResponse = z.infer<typeof knowledgeMergeSuggestionScanResponseSchema>;

// ── W18 T02 合并 / 撤销 / 失效引用清理（知识库强化设计-P1P2 §2.1~§2.3） ──
// 合并只保留目标条目：来源条目的标签、作品引用、跨条目关联迁移到目标，来源软删；
// 合并前来源快照保留 30 天，撤销窗口内可完整恢复（标签/引用/关联按迁移清单回退）。
export const KNOWLEDGE_MERGE_UNDO_DAYS = 30; // 合并可撤销窗口（天）
export const KNOWLEDGE_REF_CLEANUP_PREVIEW_MAX = 100; // 失效引用清理预览行上限

export const knowledgeMergeAcceptRequestSchema = z.object({}).strict();
export type KnowledgeMergeAcceptRequest = z.infer<typeof knowledgeMergeAcceptRequestSchema>;

export const knowledgeMergeAcceptResponseSchema = z
  .object({
    suggestion_id: id,
    // source：已被合并并软删；target：保留
    source: knowledgeMergeSuggestionEntrySchema,
    target: knowledgeMergeSuggestionEntrySchema,
    moved_tags: z.number().int().nonnegative(),
    moved_refs: z.number().int().nonnegative(),
    moved_links: z.number().int().nonnegative(),
    undo_expires_at: timestamp
  })
  .strict();
export type KnowledgeMergeAcceptResponse = z.infer<typeof knowledgeMergeAcceptResponseSchema>;

export const knowledgeMergeIgnoreResponseSchema = z
  .object({
    suggestion_id: id,
    status: z.literal('ignored')
  })
  .strict();
export type KnowledgeMergeIgnoreResponse = z.infer<typeof knowledgeMergeIgnoreResponseSchema>;

export const knowledgeMergeUndoResponseSchema = z
  .object({
    // 恢复后的来源条目（重新出现在原库）
    entry_id: id,
    target_entry_id: id,
    suggestion_id: id,
    restored_tags: z.number().int().nonnegative(),
    restored_refs: z.number().int().nonnegative(),
    restored_links: z.number().int().nonnegative()
  })
  .strict();
export type KnowledgeMergeUndoResponse = z.infer<typeof knowledgeMergeUndoResponseSchema>;

// 失效引用清理：只删引用关系不删条目；dry_run 默认 true（显式 false 才真实删除）。
export const knowledgeRefCleanupRequestSchema = z
  .object({
    dry_run: z.boolean().optional(),
    work_id: id.optional(),
    limit: z.number().int().min(1).max(KNOWLEDGE_REF_CLEANUP_PREVIEW_MAX).optional()
  })
  .strict();
export type KnowledgeRefCleanupRequest = z.infer<typeof knowledgeRefCleanupRequestSchema>;

export const knowledgeRefCleanupCandidateSchema = z
  .object({
    ref_id: id,
    work_id: id,
    work_title: z.string().max(KNOWLEDGE_TITLE_MAX),
    entry_id: id.nullable(),
    title: z.string().max(KNOWLEDGE_TITLE_MAX),
    // source_deleted：来源条目已软删；invalid：来源条目已彻底删除（entry_id 置空）
    status: z.enum(['source_deleted', 'invalid'])
  })
  .strict();
export type KnowledgeRefCleanupCandidate = z.infer<typeof knowledgeRefCleanupCandidateSchema>;

export const knowledgeRefCleanupResponseSchema = z
  .object({
    dry_run: z.boolean(),
    scanned: z.number().int().nonnegative(),
    invalid: z.number().int().nonnegative(),
    candidates: z.array(knowledgeRefCleanupCandidateSchema).max(KNOWLEDGE_REF_CLEANUP_PREVIEW_MAX),
    deleted: z.number().int().nonnegative(),
    work_id: id.nullable()
  })
  .strict();
export type KnowledgeRefCleanupResponse = z.infer<typeof knowledgeRefCleanupResponseSchema>;

// ── W18 T03 旧 structured 分批迁移（知识库强化设计-P1P2 §2.1 / §2.3） ──
// 只处理旧一代 4 类（article / paper / novel / inspiration）；按类型分批、dry_run 预览，
// 转换失败不覆盖原结构化，标记 failed 后由前端回退原文展示。
export const KNOWLEDGE_STRUCTURED_MIGRATION_TYPES = ['article', 'paper', 'novel', 'inspiration'] as const;
export const knowledgeStructuredMigrationTypeSchema = z.enum(KNOWLEDGE_STRUCTURED_MIGRATION_TYPES);
export type KnowledgeStructuredMigrationType = z.infer<typeof knowledgeStructuredMigrationTypeSchema>;
export const KNOWLEDGE_STRUCTURED_MIGRATION_BATCH_MAX = 200; // 单类型单批上限

export const knowledgeStructuredMigrationRequestSchema = z
  .object({
    dry_run: z.boolean().optional(),
    entry_types: z.array(knowledgeStructuredMigrationTypeSchema).min(1).max(4).optional(),
    limit: z.number().int().min(1).max(KNOWLEDGE_STRUCTURED_MIGRATION_BATCH_MAX).optional()
  })
  .strict();
export type KnowledgeStructuredMigrationRequest = z.infer<typeof knowledgeStructuredMigrationRequestSchema>;

export const knowledgeStructuredMigrationSampleSchema = z
  .object({
    entry_id: id,
    title: z.string().max(KNOWLEDGE_TITLE_MAX),
    // migrated：已转换（dry_run 时为「可转换」）；failed：转换失败，保留原结构并回退原文
    status: z.enum(['migrated', 'failed']),
    reason: z.string().max(200).optional()
  })
  .strict();
export type KnowledgeStructuredMigrationSample = z.infer<typeof knowledgeStructuredMigrationSampleSchema>;

export const knowledgeStructuredMigrationTypeResultSchema = z
  .object({
    entry_type: knowledgeStructuredMigrationTypeSchema,
    scanned: z.number().int().nonnegative(),
    migrated: z.number().int().nonnegative(),
    failed: z.number().int().nonnegative(),
    skipped: z.number().int().nonnegative(),
    samples: z.array(knowledgeStructuredMigrationSampleSchema).max(5)
  })
  .strict();
export type KnowledgeStructuredMigrationTypeResult = z.infer<typeof knowledgeStructuredMigrationTypeResultSchema>;

export const knowledgeStructuredMigrationResponseSchema = z
  .object({
    dry_run: z.boolean(),
    items: z.array(knowledgeStructuredMigrationTypeResultSchema).max(4),
    totals: z
      .object({
        scanned: z.number().int().nonnegative(),
        migrated: z.number().int().nonnegative(),
        failed: z.number().int().nonnegative(),
        skipped: z.number().int().nonnegative()
      })
      .strict()
  })
  .strict();
export type KnowledgeStructuredMigrationResponse = z.infer<typeof knowledgeStructuredMigrationResponseSchema>;

// 条目摘要（列表 / 检索结果）
export const knowledgeEntrySummarySchema = z
  .object({
    kind: knowledgeEntryViewSchema,
    id,
    ref_id: id.optional(),
    entry_type: knowledgeEntryTypeSchema,
    type_source: knowledgeTypeSourceSchema.default('manual'),
    type_confidence: knowledgeTypeConfidenceSchema.optional(),
    title: z.string().max(KNOWLEDGE_TITLE_MAX),
    excerpt: z.string().max(KNOWLEDGE_EXCERPT_MAX),
    tags: z.array(knowledgeTagNameSchema).max(KNOWLEDGE_TAG_COUNT_MAX),
    // D-5 C 标签双出参：与 tags 同序的标签引用（slug/name/scope/work_id）
    tag_refs: z.array(knowledgeTagRefSchema).max(KNOWLEDGE_TAG_COUNT_MAX).optional(),
    structure_status: knowledgeStructureStatusSchema,
    outline_status: knowledgeOutlineStatusSchema.optional(),
    favorite: z.boolean(),
    pinned: z.boolean(),
    ref_status: knowledgeRefStatusSchema.optional(),
    // M-Ed-6 T01：仅 kind='reference' 返回来源；缺省不输出，旧响应可解析
    origin: z.enum(['manual', 'citation']).optional(),
    // M3c-5 T11 引用计数（02 §3.1 / §5.5）：被多少个不同作品引用。
    // 可选：0 时不输出该字段；旧调用方不传/不读均兼容。
    ref_work_count: z.number().int().nonnegative().optional(),
    // W18 T04 可扫读：服务端计算的 2–3 行结构化预览与状态簇（开关关闭时不输出）
    preview: knowledgeEntryPreviewSchema.optional(),
    flags: z.array(knowledgeEntryFlagSchema).max(4).optional(),
    // W18 T06 可见性：global 默认；work 为作品私有（home_work_id 指向所属作品）
    visibility: knowledgeVisibilitySchema.optional(),
    home_work_id: id.nullable().optional(),
    created_at: timestamp,
    updated_at: timestamp
  })
  .strict();
export type KnowledgeEntrySummary = z.infer<typeof knowledgeEntrySummarySchema>;

// 响应体只读宽类型分支（06-设计更新 §3.4 存量降级）
// 详情/摘要等响应体必须能容纳存量旧一代结构化结构（含旧字段 sections/method/plot_summary/completion 等），
// 否则旧数据会导致详情接口 422。该分支为【只读、响应专用、不可用于请求】——
// 请求体（knowledgeEntryPatchRequestSchema.structured）仍严格走 knowledgeStructuredSchema，对旧字段一律拒绝。
// 注意：不得用 z.any() 兜住请求路径；z.record(z.unknown()) 的输入类型不会进入任何请求体 schema。
// zod 3.25 顶层无 z.readonly() 静态函数（TS2339），只读语义用 ZodType.readonly() 实例方法标记。
export const knowledgeStructuredResponseSchema = z
  .union([knowledgeStructuredSchema.nullable(), z.record(z.unknown())])
  .nullable()
  .readonly();

// 条目详情（含原文、结构化、大纲、版本；详情接口才返回 original_text）
// structured 用只读宽类型以容纳存量旧结构（06-设计更新 §3.4），请求体仍走严格 schema。
export const knowledgeEntryDetailSchema = knowledgeEntrySummarySchema
  .extend({
    original_text: z.string(),
    structured: knowledgeStructuredResponseSchema,
    outline: knowledgeOutlineSchema.nullable(),
    version: z.number().int().nonnegative(),
    content_hash: z.string(),
    source_entry_id: id.optional()
  })
  .strict();
export type KnowledgeEntryDetail = z.infer<typeof knowledgeEntryDetailSchema>;

// 标签
// M3c-5 T04：新增双域 / 治理字段，全部可选，保证旧调用方（只传 id/name/entry_count）与
// 旧响应解析不受影响（web 端 `.strict()` 数组解析仍通过）。
export const knowledgeTagSchema = z
  .object({
    id,
    name: knowledgeTagNameSchema,
    entry_count: z.number().int().nonnegative(),
    slug: z.string().max(KNOWLEDGE_TAG_NAME_MAX).optional(),
    scope: z.enum(['author', 'work']).optional(),
    work_id: id.nullable().optional(),
    category: z.enum(['theme', 'element', 'craft', 'mood', 'usage', 'entity', 'custom']).optional(),
    description: z.string().max(200).nullable().optional(),
    is_system: z.boolean().optional(),
    is_pinned: z.boolean().optional(),
    status: z.enum(['active', 'disabled', 'merged']).optional(),
    merged_into_id: id.nullable().optional(),
    usage_count: z.number().int().nonnegative().optional()
  })
  .strict();
export type KnowledgeTag = z.infer<typeof knowledgeTagSchema>;

// 跨条目关联
export const knowledgeLinkSchema = z
  .object({
    id,
    source_entry_id: id,
    target_entry_id: id,
    kind: knowledgeLinkKindSchema,
    score: z.number().finite().optional(),
    source_title: z.string().max(KNOWLEDGE_TITLE_MAX),
    target_title: z.string().max(KNOWLEDGE_TITLE_MAX),
    created_at: timestamp
  })
  .strict();
export type KnowledgeLink = z.infer<typeof knowledgeLinkSchema>;

// M-Ed-6 T01：作品库引用来源（手动加入 / 正文引用自动收录）；存量默认 manual
export const knowledgeRefOriginSchema = z.enum(['manual', 'citation']);
export type KnowledgeRefOrigin = z.infer<typeof knowledgeRefOriginSchema>;

// 作品引用（快照）
export const knowledgeRefSchema = z
  .object({
    id,
    entry_id: id.optional(),
    title: z.string().max(KNOWLEDGE_TITLE_MAX),
    entry_type: knowledgeEntryTypeSchema,
    tags: z.array(knowledgeTagNameSchema).max(KNOWLEDGE_TAG_COUNT_MAX),
    // D-5 C 标签双出参：与 tags 同序的标签引用（slug/name/scope/work_id）
    tag_refs: z.array(knowledgeTagRefSchema).max(KNOWLEDGE_TAG_COUNT_MAX).optional(),
    excerpt: z.string().max(KNOWLEDGE_EXCERPT_MAX),
    status: knowledgeRefStatusSchema,
    favorite: z.boolean(),
    pinned: z.boolean(),
    // M-Ed-6 T01：来源徽标；缺省 manual（兼容旧数据与旧响应）
    origin: knowledgeRefOriginSchema.default('manual'),
    created_at: timestamp
  })
  .strict();
export type KnowledgeRef = z.infer<typeof knowledgeRefSchema>;

// M-Ed-6 T01：作品库引用列表过滤（不传 origin 返回全部，兼容旧客户端）
export const knowledgeRefsQuerySchema = z
  .object({
    origin: knowledgeRefOriginSchema.optional()
  })
  .strict();
export type KnowledgeRefsQuery = z.infer<typeof knowledgeRefsQuerySchema>;

// ───────────────────── M-Ed-6 T01：正文知识引用（knowledge_text_citations） ─────────────────────
// 口径（02 §2.2 / §五）：
//   - citation_type：reference（引用）/ excerpt（摘录，不改正文）/ inspiration（灵感，不自动收录）；
//   - status 不落库，读取时派生：detached_at → detached；entry_id 为空 → invalid；
//     条目 deleted_at → source_deleted；否则 active；
//   - excerpt ≤120 字，任何类型都不写正文、不改 content_hash。

export const KNOWLEDGE_CITATION_EXCERPT_MAX = 120;

export const knowledgeCitationTypeSchema = z.enum(['reference', 'excerpt', 'inspiration']);
export type KnowledgeCitationType = z.infer<typeof knowledgeCitationTypeSchema>;

export const knowledgeCitationStatusSchema = z.enum(['active', 'source_deleted', 'invalid', 'detached']);
export type KnowledgeCitationStatus = z.infer<typeof knowledgeCitationStatusSchema>;

export const knowledgeTextCitationSchema = z
  .object({
    id,
    work_id: id,
    entry_id: id.nullable(),
    entry_title: z.string().max(KNOWLEDGE_TITLE_MAX),
    entry_type: z.string().max(32),
    chapter_id: id,
    paragraph_pid: id,
    range_start: z.number().int().nonnegative().nullable(),
    range_end: z.number().int().nonnegative().nullable(),
    excerpt: z.string().max(KNOWLEDGE_CITATION_EXCERPT_MAX),
    citation_type: knowledgeCitationTypeSchema,
    status: knowledgeCitationStatusSchema,
    created_at: timestamp,
    updated_at: timestamp
  })
  .strict();
export type KnowledgeTextCitation = z.infer<typeof knowledgeTextCitationSchema>;

const citationRangeShape = {
  paragraph_pid: id,
  range_start: z.number().int().nonnegative().nullable().optional(),
  range_end: z.number().int().nonnegative().nullable().optional(),
  excerpt: z.string().max(KNOWLEDGE_CITATION_EXCERPT_MAX).optional()
};

function assertCitationRange(value: {
  range_start?: number | null | undefined;
  range_end?: number | null | undefined;
}): boolean {
  if (value.range_start === undefined || value.range_start === null) return true;
  if (value.range_end === undefined || value.range_end === null) return true;
  return value.range_end >= value.range_start;
}

/** 创建引用（幂等：同 entry + 章 + 段落已存在则更新并返回 created=false） */
export const knowledgeCitationCreateRequestSchema = z
  .object({
    entry_id: id,
    ...citationRangeShape,
    citation_type: knowledgeCitationTypeSchema.default('reference')
  })
  .strict()
  .refine(assertCitationRange, { message: 'range_end 必须不小于 range_start', path: ['range_end'] });
export type KnowledgeCitationCreateRequest = z.infer<typeof knowledgeCitationCreateRequestSchema>;

export const knowledgeCitationCreateResponseSchema = z
  .object({
    citation: knowledgeTextCitationSchema,
    /** true=新建（201），false=幂等更新/恢复（200） */
    created: z.boolean()
  })
  .strict();
export type KnowledgeCitationCreateResponse = z.infer<typeof knowledgeCitationCreateResponseSchema>;

/** 重挂到同章新段落（跨章 409；已解除引用拒绝，需重新创建） */
export const knowledgeCitationRebindRequestSchema = z
  .object({
    ...citationRangeShape
  })
  .strict()
  .refine(assertCitationRange, { message: 'range_end 必须不小于 range_start', path: ['range_end'] });
export type KnowledgeCitationRebindRequest = z.infer<typeof knowledgeCitationRebindRequestSchema>;

export const knowledgeCitationDetachResponseSchema = z
  .object({
    citation: knowledgeTextCitationSchema
  })
  .strict();
export type KnowledgeCitationDetachResponse = z.infer<typeof knowledgeCitationDetachResponseSchema>;

/** 删除响应：citation_count 顶层可选，不依赖 referenced_by；旧响应可解析 */
export const knowledgeDeleteResponseSchema = z
  .object({
    referenced_by: z
      .array(
        z
          .object({
            work_id: id,
            work_title: z.string().max(200),
            ref_count: z.number().int().nonnegative()
          })
          .strict()
      )
      .max(1000),
    citation_count: z.number().int().nonnegative().optional().default(0)
  })
  .strict();
export type KnowledgeDeleteResponse = z.infer<typeof knowledgeDeleteResponseSchema>;

// ───────────────────────────── 请求 Schema（§3.3 / §3.4） ─────────────────────────────

// 乐观锁版本号
export const knowledgeExpectedVersionSchema = z.number().int().nonnegative().optional();

// 创建条目（粘贴录入，同步建条目 + 入队结构化）
export const knowledgeEntryCreateRequestSchema = z
  .object({
    scope: knowledgeScopeSchema,
    work_id: id.optional(),
    entry_type: knowledgeEntryTypeSchema.optional(),
    title: z.string().max(KNOWLEDGE_TITLE_MAX).optional(),
    text: z.string().min(1).max(KNOWLEDGE_TEXT_MAX_CHARS),
    tags: knowledgeTagsSchema.optional(),
    allow_structure: z.boolean().optional(),
    // W18 T06：默认 global；visibility='work' 时必须给 home_work_id（或 scope='work' + work_id）
    visibility: knowledgeVisibilitySchema.optional(),
    home_work_id: id.optional()
  })
  .strict();
export type KnowledgeEntryCreateRequest = z.infer<typeof knowledgeEntryCreateRequestSchema>;

// W18 T06 切换可见性：必须显式 confirm（前端二次确认），服务端写审计
export const knowledgeEntryVisibilityRequestSchema = z
  .object({
    visibility: knowledgeVisibilitySchema,
    home_work_id: id.optional(),
    confirm: z.literal(true)
  })
  .strict();
export type KnowledgeEntryVisibilityRequest = z.infer<typeof knowledgeEntryVisibilityRequestSchema>;

export const knowledgeEntryVisibilityResponseSchema = z
  .object({
    id,
    visibility: knowledgeVisibilitySchema,
    home_work_id: id.nullable(),
    library_scope: knowledgeScopeSchema,
    work_id: id.nullable()
  })
  .strict();
export type KnowledgeEntryVisibilityResponse = z.infer<typeof knowledgeEntryVisibilityResponseSchema>;

// 修改条目（乐观锁；structured / outline 为受控结构）
export const knowledgeEntryPatchRequestSchema = z
  .object({
    title: z.string().max(KNOWLEDGE_TITLE_MAX).optional(),
    original_text: z.string().optional(),
    structured: knowledgeStructuredSchema.optional(),
    outline: knowledgeOutlineSchema.optional(),
    entry_type: knowledgeEntryTypeSchema.optional(),
    tags: knowledgeTagsSchema.optional(),
    expected_version: knowledgeExpectedVersionSchema,
    context_work_id: id.optional()
  })
  .strict();
export type KnowledgeEntryPatchRequest = z.infer<typeof knowledgeEntryPatchRequestSchema>;

// 检索 / 列表（四维 + 时间字段切换 + 收藏置顶 + 回收站 + 游标分页）
export const knowledgeSearchQuerySchema = z
  .object({
    scope: knowledgeScopeSchema,
    work_id: id.optional(),
    keyword: z.string().max(KNOWLEDGE_KEYWORD_MAX).optional(),
    types: z.array(knowledgeEntryTypeSchema).optional(),
    tag_ids: z.array(id).max(KNOWLEDGE_TAG_COUNT_MAX).optional(),
    time_field: knowledgeTimeFieldSchema.default('created_at'),
    time_from: timestamp.optional(),
    time_to: timestamp.optional(),
    favorite: z.preprocess(coerceQueryBoolean, z.boolean().optional()),
    pinned: z.preprocess(coerceQueryBoolean, z.boolean().optional()),
    deleted: z.preprocess(coerceQueryBoolean, z.boolean().optional()),
    cursor: z.string().optional(),
    limit: z.coerce.number().int().min(1).max(100).default(50)
  })
  .strict();
export type KnowledgeSearchQuery = z.infer<typeof knowledgeSearchQuerySchema>;

// 检索响应（游标分页；空结果 total=0、next_cursor=null）
export const knowledgeSearchResponseSchema = z
  .object({
    items: z.array(knowledgeEntrySummarySchema),
    total: z.number().int().nonnegative(),
    next_cursor: z.string().nullable()
  })
  .strict();
export type KnowledgeSearchResponse = z.infer<typeof knowledgeSearchResponseSchema>;

// 标签操作：新建 / 重命名
export const knowledgeTagRequestSchema = z
  .object({
    scope: knowledgeScopeSchema,
    work_id: id.optional(),
    name: knowledgeTagNameSchema
  })
  .strict();
export type KnowledgeTagRequest = z.infer<typeof knowledgeTagRequestSchema>;

// 标签列表查询（?scope=&work_id=；scope 必填，作品库可带 work_id）
export const knowledgeTagListQuerySchema = z
  .object({
    scope: knowledgeScopeSchema,
    work_id: id.optional()
  })
  .strict();
export type KnowledgeTagListQuery = z.infer<typeof knowledgeTagListQuerySchema>;

// 重命名标签（仅 name；重命名后刷新相关条目 search_text）
// 保留供旧调用方使用；新端点 PATCH 使用 updateTagBody（兼容仅传 name）。
export const knowledgeTagRenameRequestSchema = z
  .object({
    name: z.string().trim().min(1).max(KNOWLEDGE_TAG_NAME_MAX)
  })
  .strict();
export type KnowledgeTagRenameRequest = z.infer<typeof knowledgeTagRenameRequestSchema>;

// ───────────────────────────── M3c-5 T04 双域标签请求 / 响应契约 ─────────────────────────────
// 依据：docs/04-功能交付档案/M3c-5-知识库增强/02-技术方案.md §3.1、§4
// 兼容策略：新增字段全部可选；create 的 scope 兼容旧值 'global'（映射为 'author'），
//           旧调用方 `{ scope: 'global'|'work', name }` 不传新字段依旧通过。

export const tagDomainScopeSchema = z.enum(['author', 'work']);
export type TagDomainScope = z.infer<typeof tagDomainScopeSchema>;

export const tagCategorySchema = z.enum([
  'theme',
  'element',
  'craft',
  'mood',
  'usage',
  'entity',
  'custom'
]);
export type TagCategory = z.infer<typeof tagCategorySchema>;

export const tagStatusSchema = z.enum(['active', 'disabled', 'merged']);
export type TagStatus = z.infer<typeof tagStatusSchema>;

// 创建标签：scope 缺省 author；接受旧值 global（等价 author）。
// 服务端归一为 slug；is_system / status / merged_into_id 由服务端控制，不接受外部写入。
const createScopeSchema = z
  .enum(['author', 'work', 'global'])
  .default('author')
  .transform((value): TagDomainScope => (value === 'global' ? 'author' : value));

export const createTagBodySchema = z
  .object({
    scope: createScopeSchema,
    work_id: id.nullable().optional(),
    name: knowledgeTagNameSchema,
    category: tagCategorySchema.optional(),
    description: z.string().max(200).nullable().optional()
  })
  .strict();
export type CreateTagBody = z.infer<typeof createTagBodySchema>;

// 更新标签：改名 / 分类 / 说明 / 置顶 / 启用禁用（scope 与 work_id 不可变更）。
export const updateTagBodySchema = z
  .object({
    name: knowledgeTagNameSchema.optional(),
    category: tagCategorySchema.optional(),
    description: z.string().max(200).nullable().optional(),
    is_pinned: z.boolean().optional(),
    status: z.enum(['active', 'disabled']).optional()
  })
  .strict()
  .refine((value) => Object.keys(value).length > 0, {
    message: '至少提供一个待更新字段'
  });
export type UpdateTagBody = z.infer<typeof updateTagBodySchema>;

// 合并标签（02 §3.1）：{ from_id, to_id }，服务端校验同域同库。
export const mergeTagBodySchema = z
  .object({
    from_id: id,
    to_id: id
  })
  .strict();
export type MergeTagBody = z.infer<typeof mergeTagBodySchema>;
/** 02 §3.1 约定的契约名，保留别名避免调用方改名 */
export const knowledgeTagMergeRequestSchema = mergeTagBodySchema;
export type KnowledgeTagMergeRequest = MergeTagBody;

// 合并响应：迁移 / 去重关联计数。
export const mergeTagResponseSchema = z
  .object({
    from_id: id,
    to_id: id,
    moved_links: z.number().int().nonnegative(),
    dropped_links: z.number().int().nonnegative()
  })
  .strict();
export type MergeTagResponse = z.infer<typeof mergeTagResponseSchema>;

// ── M3c-5 T08：标签搜索（管理页分组 / 搜索 / 使用次数 / 状态） ──
// 依据：docs/04-功能交付档案/M3c-5-知识库增强/02-技术方案.md §5.2、§6.1
// 搜索与治理字段（category / status / usage_count / scope）旧 GET /tags 不透出，
// 管理页统一走 GET /tags/search（服务端 searchTags）。

// 搜索项：DomainTagView 形状（治理字段必填，与旧 knowledgeTagSchema 的可选口径区分）
export const knowledgeTagSearchItemSchema = z
  .object({
    id,
    name: knowledgeTagNameSchema,
    slug: z.string().max(KNOWLEDGE_TAG_NAME_MAX),
    scope: tagDomainScopeSchema,
    work_id: id.nullable(),
    category: tagCategorySchema,
    description: z.string().max(200).nullable(),
    is_system: z.boolean(),
    is_pinned: z.boolean(),
    status: tagStatusSchema,
    merged_into_id: id.nullable(),
    usage_count: z.number().int().nonnegative()
  })
  .strict();
export type KnowledgeTagSearchItem = z.infer<typeof knowledgeTagSearchItemSchema>;

// 搜索结果：当前页 + 分页元信息（服务端上限 page_size=100）
export const knowledgeTagSearchResponseSchema = z
  .object({
    items: z.array(knowledgeTagSearchItemSchema),
    total: z.number().int().nonnegative(),
    page: z.number().int().positive(),
    page_size: z.number().int().positive()
  })
  .strict();
export type KnowledgeTagSearchResponse = z.infer<typeof knowledgeTagSearchResponseSchema>;

// 搜索查询（?q=&scope=&work_id=&category=&status=&page=&page_size=）
// 查询串为字符串，page / page_size 用 coerce 归一为整数。
export const knowledgeTagSearchQuerySchema = z
  .object({
    q: z.string().trim().max(100).optional(),
    scope: tagDomainScopeSchema.optional(),
    work_id: id.optional(),
    category: tagCategorySchema.optional(),
    status: z.enum(['active', 'disabled', 'merged', 'all']).optional(),
    page: z.coerce.number().int().min(1).optional(),
    page_size: z.coerce.number().int().min(1).max(100).optional()
  })
  .strict();
export type KnowledgeTagSearchQuery = z.infer<typeof knowledgeTagSearchQuerySchema>;

// 收藏 / 置顶
export const knowledgeFlagsRequestSchema = z
  .object({
    favorite: z.boolean().optional(),
    pinned: z.boolean().optional()
  })
  .strict();
export type KnowledgeFlagsRequest = z.infer<typeof knowledgeFlagsRequestSchema>;

// 手动关联
export const knowledgeLinkCreateRequestSchema = z
  .object({
    source_entry_id: id,
    target_entry_id: id
  })
  .strict();
export type KnowledgeLinkCreateRequest = z.infer<typeof knowledgeLinkCreateRequestSchema>;

// 批量引用全局条目
export const knowledgeRefCreateRequestSchema = z
  .object({
    entry_ids: z.array(id).min(1).max(KNOWLEDGE_REF_TARGET_MAX)
  })
  .strict();
export type KnowledgeRefCreateRequest = z.infer<typeof knowledgeRefCreateRequestSchema>;

// 另存为作品副本
export const knowledgeRefCopyRequestSchema = z
  .object({
    keep_ref: z.boolean().optional(),
    title: z.string().max(KNOWLEDGE_TITLE_MAX).optional()
  })
  .strict();
export type KnowledgeRefCopyRequest = z.infer<typeof knowledgeRefCopyRequestSchema>;

// 彻底删除
export const knowledgeEntryPurgeRequestSchema = z
  .object({
    confirm: z.literal(true)
  })
  .strict();
export type KnowledgeEntryPurgeRequest = z.infer<typeof knowledgeEntryPurgeRequestSchema>;

// ───────────────────────────── M3c-5 T12 引用预检 ─────────────────────────────
// 依据：docs/04-功能交付档案/M3c-5-知识库增强/02-技术方案.md §5.5
// 响应：单个全局条目被哪些作品引用，按 ref_count 降序；total_refs 为全部引用次数（含同作品多次）。
export const knowledgeReferencesPreviewSchema = z
  .object({
    entry_id: z.string().min(1),
    references: z.array(
      z.object({
        work_id: z.string().min(1),
        work_title: z.string(),
        ref_count: z.number().int().min(1)
      })
    ),
    total_refs: z.number().int().min(0)
  })
  .strict();
export type KnowledgeReferencesPreview = z.infer<typeof knowledgeReferencesPreviewSchema>;

// 重试结构化 / 改判类型后重建（body { entry_type?: 枚举 }；已有运行中结构化作业 409）
export const knowledgeRestructureRequestSchema = z
  .object({
    entry_type: knowledgeEntryTypeSchema.optional()
  })
  .strict();
export type KnowledgeRestructureRequest = z.infer<typeof knowledgeRestructureRequestSchema>;

// ───────────────────────────── R10 批量操作端点（方案 C 多选） ─────────────────────────────
// 依据：docs/04-功能交付档案/M3c-3-知识库/07-变更任务规划-11类扩展.md §R10
// 批量上限与既有 entry_ids 口径一致；跨作者/跨作品条目计入 rejected；部分失败不整批回滚。
export const KNOWLEDGE_BATCH_MAX = 200;

// 批量操作公共：entry_ids 必填（1..200），work_id/scope 可选（作品隔离口径复用条目级校验）
const knowledgeBatchBaseSchema = z.object({
  entry_ids: z.array(id).min(1).max(KNOWLEDGE_BATCH_MAX)
});

// 批量导出：选中条目集合 → 详情数组 + rejected（跨作者/跨作品被过滤）
export const knowledgeBatchExportRequestSchema = knowledgeBatchBaseSchema
  .extend({
    scope: z.enum(['global', 'work']).default('global'),
    work_id: id.optional()
  })
  .strict();
export type KnowledgeBatchExportRequest = z.infer<typeof knowledgeBatchExportRequestSchema>;

// 批量导出响应
export const knowledgeBatchExportResponseSchema = z
  .object({
    items: z.array(knowledgeEntryDetailSchema),
    rejected: z.array(id)
  })
  .strict();
export type KnowledgeBatchExportResponse = z.infer<typeof knowledgeBatchExportResponseSchema>;

// 批量软删除（逐条；跨作者/跨作品 → rejected）
export const knowledgeBatchDeleteRequestSchema = knowledgeBatchBaseSchema
  .extend({
    scope: z.enum(['global', 'work']).default('global'),
    work_id: id.optional()
  })
  .strict();
export type KnowledgeBatchDeleteRequest = z.infer<typeof knowledgeBatchDeleteRequestSchema>;

// 批量删除响应（逐条结果：成功 id 集 + rejected id 集）
export const knowledgeBatchDeleteResponseSchema = z
  .object({
    deleted: z.array(id),
    rejected: z.array(id)
  })
  .strict();
export type KnowledgeBatchDeleteResponse = z.infer<typeof knowledgeBatchDeleteResponseSchema>;

// 批量收藏/置顶（favorite/pinned 至少一个）
export const knowledgeBatchFlagsRequestSchema = knowledgeBatchBaseSchema
  .extend({
    scope: z.enum(['global', 'work']).default('global'),
    work_id: id.optional(),
    favorite: z.boolean().optional(),
    pinned: z.boolean().optional()
  })
  .strict()
  .refine((v) => v.favorite !== undefined || v.pinned !== undefined, {
    message: 'favorite or pinned is required'
  });
export type KnowledgeBatchFlagsRequest = z.infer<typeof knowledgeBatchFlagsRequestSchema>;

// 批量收藏响应
export const knowledgeBatchFlagsResponseSchema = z
  .object({
    updated: z.array(id),
    rejected: z.array(id)
  })
  .strict();
export type KnowledgeBatchFlagsResponse = z.infer<typeof knowledgeBatchFlagsResponseSchema>;

// ── 接口契约 §5.4 条目标签增量 ──
// 单条：POST /knowledge/:id/tags，body { add, remove }；标签可传 slug 或展示名，服务端归一。
// 只增删关联，不删除标签主数据；同批 add/remove 同名时 remove 生效（集合语义）。
export const knowledgeEntryTagsPatchRequestSchema = z
  .object({
    add: z.array(knowledgeTagNameSchema).max(KNOWLEDGE_TAG_COUNT_MAX).default([]),
    remove: z.array(knowledgeTagNameSchema).max(KNOWLEDGE_TAG_COUNT_MAX).default([])
  })
  .strict();
export type KnowledgeEntryTagsPatchRequest = z.infer<typeof knowledgeEntryTagsPatchRequestSchema>;

export const knowledgeEntryTagsPatchResponseSchema = z
  .object({
    tags: z.array(knowledgeTagNameSchema).max(KNOWLEDGE_TAG_COUNT_MAX)
  })
  .strict();
export type KnowledgeEntryTagsPatchResponse = z.infer<typeof knowledgeEntryTagsPatchResponseSchema>;

// 批量：POST /knowledge/batch/tags，body { entry_ids, add, remove }；
// 逐条成功/拒绝，部分失败不整批回滚（与 batch flags 同口径）。
export const knowledgeBatchTagsRequestSchema = knowledgeBatchBaseSchema
  .extend({
    add: z.array(knowledgeTagNameSchema).max(KNOWLEDGE_TAG_COUNT_MAX).default([]),
    remove: z.array(knowledgeTagNameSchema).max(KNOWLEDGE_TAG_COUNT_MAX).default([])
  })
  .strict();
export type KnowledgeBatchTagsRequest = z.infer<typeof knowledgeBatchTagsRequestSchema>;

export const knowledgeBatchTagsResponseSchema = z
  .object({
    updated: z.array(id),
    rejected: z.array(id)
  })
  .strict();
export type KnowledgeBatchTagsResponse = z.infer<typeof knowledgeBatchTagsResponseSchema>;

// 库摘要查询（可选作品库）
export const knowledgeSummaryQuerySchema = z
  .object({
    work_id: id.optional()
  })
  .strict();
export type KnowledgeSummaryQuery = z.infer<typeof knowledgeSummaryQuerySchema>;

// ───────────────────────────── M4-T9 知识库旧端点迁移：detect-type / similar / markdown-render ─────────────────────────────

// 类型判定（旧 POST /knowledge/detect-type）：raw_content 必填，manual 可显式指定类型
export const knowledgeDetectTypeRequestSchema = z
  .object({
    raw_content: z.string().min(1).max(KNOWLEDGE_TEXT_MAX_CHARS),
    manual: knowledgeEntryTypeSchema.optional(),
    title: z.string().max(KNOWLEDGE_TITLE_MAX).optional(),
    file_name: z.string().max(200).optional()
  })
  .strict();
export type KnowledgeDetectTypeRequest = z.infer<typeof knowledgeDetectTypeRequestSchema>;

// 类型判定响应（复用 classify.ts 的 ClassifyResult 形状：type/confidence/reasons/warnings）
export const knowledgeDetectTypeResponseSchema = z
  .object({
    type: knowledgeEntryTypeSchema,
    confidence: z.number().min(0).max(1),
    reasons: z.array(z.string()),
    warnings: z.array(z.string())
  })
  .strict();
export type KnowledgeDetectTypeResponse = z.infer<typeof knowledgeDetectTypeResponseSchema>;

// 相似检索查询（旧 GET /entries/:id/similar）：entry_id 必填，limit 可调
export const knowledgeSimilarQuerySchema = z
  .object({
    limit: z.coerce.number().int().min(1).max(50).default(10)
  })
  .strict();
export type KnowledgeSimilarQuery = z.infer<typeof knowledgeSimilarQuerySchema>;

// 相似条目项
export const knowledgeSimilarItemSchema = z
  .object({
    entry_id: id,
    title: z.string().max(KNOWLEDGE_TITLE_MAX),
    entry_type: knowledgeEntryTypeSchema,
    excerpt: z.string().max(KNOWLEDGE_EXCERPT_MAX),
    score: z.number()
  })
  .strict();
export type KnowledgeSimilarItem = z.infer<typeof knowledgeSimilarItemSchema>;

// 相似检索响应
export const knowledgeSimilarResponseSchema = z
  .object({
    items: z.array(knowledgeSimilarItemSchema)
  })
  .strict();
export type KnowledgeSimilarResponse = z.infer<typeof knowledgeSimilarResponseSchema>;

// Markdown 渲染（旧 POST /markdown/render）：text 必填，返回 html（正文预览，纯渲染不落库）
export const knowledgeMarkdownRenderRequestSchema = z
  .object({
    text: z.string().max(1_000_000)
  })
  .strict();
export type KnowledgeMarkdownRenderRequest = z.infer<typeof knowledgeMarkdownRenderRequestSchema>;

// Markdown 渲染响应
export const knowledgeMarkdownRenderResponseSchema = z
  .object({
    html: z.string()
  })
  .strict();
export type KnowledgeMarkdownRenderResponse = z.infer<typeof knowledgeMarkdownRenderResponseSchema>;

// ───────────────────────────── M3c-5 T05 标签建议契约 ─────────────────────────────
// 依据：docs/04-功能交付档案/M3c-5-知识库增强/02-技术方案.md §2.2、§3.1、§4
// T05 只交付「入队 + 查询 + 建议表持久化骨架」；decide（采纳/忽略）契约留 T07。

export const tagSuggestionStatusSchema = z.enum(['pending', 'accepted', 'ignored']);
export type TagSuggestionStatus = z.infer<typeof tagSuggestionStatusSchema>;

export const tagSuggestionSourceSchema = z.enum(['rule', 'llm', 'both']);
export type TagSuggestionSource = z.infer<typeof tagSuggestionSourceSchema>;

export const knowledgeTagSuggestionSchema = z
  .object({
    id,
    entry_id: id,
    name: knowledgeTagNameSchema,
    slug: z.string().min(1).max(KNOWLEDGE_TAG_NAME_MAX),
    category: tagCategorySchema,
    confidence: z.number().min(0).max(1),
    source: tagSuggestionSourceSchema,
    reason: z.string().max(200).nullable(),
    status: tagSuggestionStatusSchema,
    created_at: timestamp,
    decided_at: timestamp.nullable()
  })
  .strict();
export type KnowledgeTagSuggestion = z.infer<typeof knowledgeTagSuggestionSchema>;

// 待处理建议列表：默认 pending
export const knowledgeTagSuggestionListQuerySchema = z
  .object({
    status: tagSuggestionStatusSchema.optional()
  })
  .strict();
export type KnowledgeTagSuggestionListQuery = z.infer<typeof knowledgeTagSuggestionListQuerySchema>;

// 批量建议作业：一次最多 KNOWLEDGE_BATCH_MAX（200）条
export const knowledgeTagSuggestBatchRequestSchema = z
  .object({
    entry_ids: z.array(id).min(1).max(KNOWLEDGE_BATCH_MAX)
  })
  .strict();
export type KnowledgeTagSuggestBatchRequest = z.infer<typeof knowledgeTagSuggestBatchRequestSchema>;

// ── T07：手动建议与采纳/忽略契约（02 §3.1、§4、§5.3） ──

// 手动建议请求：默认只返回不写库；apply_prefill=true 时把 ≥0.8 受控词写入条目标签
export const knowledgeTagSuggestRequestSchema = z
  .object({
    apply_prefill: z.boolean().optional()
  })
  .strict();
export type KnowledgeTagSuggestRequest = z.infer<typeof knowledgeTagSuggestRequestSchema>;

// 新标签候选（非持久化视图，来自 provider 输出）
export const knowledgeTagCandidateSchema = z
  .object({
    name: knowledgeTagNameSchema,
    category: tagCategorySchema,
    confidence: z.number().min(0).max(1),
    reason: z.string().max(200)
  })
  .strict();
export type KnowledgeTagCandidate = z.infer<typeof knowledgeTagCandidateSchema>;

// 手动建议响应：items 为持久化建议视图、candidates 为非持久化候选、prefilled 为自动填充项
export const knowledgeTagSuggestResponseSchema = z
  .object({
    items: z.array(knowledgeTagSuggestionSchema),
    candidates: z.array(knowledgeTagCandidateSchema),
    llm_dropped: z.boolean(),
    prefilled: z.array(knowledgeTagSuggestionSchema)
  })
  .strict();
export type KnowledgeTagSuggestResponse = z.infer<typeof knowledgeTagSuggestResponseSchema>;

// 采纳或忽略：action='accept' | 'ignore'；同一 (id, action) 幂等，反向操作 409
export const knowledgeTagSuggestionDecideRequestSchema = z
  .object({
    ids: z.array(id).min(1).max(200),
    action: z.enum(['accept', 'ignore'])
  })
  .strict();
export type KnowledgeTagSuggestionDecideRequest = z.infer<typeof knowledgeTagSuggestionDecideRequestSchema>;

// 采纳/忽略响应
export const knowledgeTagSuggestionDecideResponseSchema = z
  .object({
    accepted: z.number().int().nonnegative(),
    ignored: z.number().int().nonnegative(),
    already_decided: z.array(id)
  })
  .strict();
export type KnowledgeTagSuggestionDecideResponse = z.infer<typeof knowledgeTagSuggestionDecideResponseSchema>;

// ───────────────────────────── 错误码约定（§4.8，T04） ─────────────────────────────

export const knowledgeErrorCode = {
  // 409 业务冲突
  KNOWLEDGE_ENTRY_DUPLICATE: 'KNOWLEDGE_ENTRY_DUPLICATE',
  KNOWLEDGE_VERSION_CONFLICT: 'KNOWLEDGE_VERSION_CONFLICT',
  KNOWLEDGE_JOB_RUNNING: 'KNOWLEDGE_JOB_RUNNING',
  KNOWLEDGE_REF_READONLY: 'KNOWLEDGE_REF_READONLY',
  KNOWLEDGE_REF_EXISTS: 'KNOWLEDGE_REF_EXISTS',
  KNOWLEDGE_LINK_EXISTS: 'KNOWLEDGE_LINK_EXISTS',
  KNOWLEDGE_LINK_SELF: 'KNOWLEDGE_LINK_SELF',
  KNOWLEDGE_LINK_CROSS_LIBRARY: 'KNOWLEDGE_LINK_CROSS_LIBRARY',
  KNOWLEDGE_TAG_NAME_EXISTS: 'KNOWLEDGE_TAG_NAME_EXISTS',
  KNOWLEDGE_ENTRY_DELETED: 'KNOWLEDGE_ENTRY_DELETED',
  KNOWLEDGE_ENTRY_NOT_DELETED: 'KNOWLEDGE_ENTRY_NOT_DELETED',
  KNOWLEDGE_ENTRY_REFERENCED: 'KNOWLEDGE_ENTRY_REFERENCED',
  KNOWLEDGE_RESTORE_NEEDS_RESOLUTION: 'KNOWLEDGE_RESTORE_NEEDS_RESOLUTION',
  KNOWLEDGE_BACKUP_VERSION_UNSUPPORTED: 'KNOWLEDGE_BACKUP_VERSION_UNSUPPORTED',
  // 413 文件过大
  KNOWLEDGE_FILE_TOO_LARGE: 'KNOWLEDGE_FILE_TOO_LARGE',
  // 415 文件类型不支持
  KNOWLEDGE_FILE_TYPE_UNSUPPORTED: 'KNOWLEDGE_FILE_TYPE_UNSUPPORTED',
  // 422 校验 / 解析失败
  KNOWLEDGE_TEXT_EMPTY: 'KNOWLEDGE_TEXT_EMPTY',
  KNOWLEDGE_TEXT_TOO_LARGE: 'KNOWLEDGE_TEXT_TOO_LARGE',
  KNOWLEDGE_PARSE_FAILED: 'KNOWLEDGE_PARSE_FAILED',
  KNOWLEDGE_MARKDOWN_INVALID: 'KNOWLEDGE_MARKDOWN_INVALID',
  KNOWLEDGE_BACKUP_INVALID: 'KNOWLEDGE_BACKUP_INVALID',
  KNOWLEDGE_IMPORT_INVALID: 'KNOWLEDGE_IMPORT_INVALID'
} as const;
export type KnowledgeErrorCode = (typeof knowledgeErrorCode)[keyof typeof knowledgeErrorCode];

// ───────────────────────────── 游标编码（§5.6，T04） ─────────────────────────────
// 游标编码 `updated_at + id`，base64url 编码，往返可逆；非法输入返回 `null` 而非抛错。
// 不暴露 SQL 内部格式（`updated_at|id` 分隔符仅内部实现细节）。

const CURSOR_SEP = '|';

function isValidCursorPayload(updatedAt: string, entryId: string): boolean {
  if (typeof updatedAt !== 'string' || typeof entryId !== 'string') return false;
  if (updatedAt.length === 0 || entryId.length === 0) return false;
  // 时间必须是合法 ISO datetime，id 必须是 uuid
  return z.string().datetime().safeParse(updatedAt).success && id.safeParse(entryId).success;
}

/**
 * 编码游标：`encodeCursor(updatedAt, id) -> base64url("updatedAt|id")`。
 * 非法输入返回 `null`。
 */
export function encodeCursor(updatedAt: string, entryId: string): string | null {
  if (!isValidCursorPayload(updatedAt, entryId)) return null;
  const payload = `${updatedAt}${CURSOR_SEP}${entryId}`;
  return Buffer.from(payload, 'utf8').toString('base64url');
}

/**
 * 解码游标：`decodeCursor(cursor) -> { updatedAt, id } | null`。
 * 非法 / 格式错误返回 `null` 而非抛错。
 */
export function decodeCursor(cursor: string): { updatedAt: string; id: string } | null {
  if (typeof cursor !== 'string' || cursor.length === 0) return null;
  let payload: string;
  try {
    payload = Buffer.from(cursor, 'base64url').toString('utf8');
  } catch {
    return null;
  }
  const sepIndex = payload.indexOf(CURSOR_SEP);
  if (sepIndex < 0) return null;
  const updatedAt = payload.slice(0, sepIndex);
  const entryId = payload.slice(sepIndex + CURSOR_SEP.length);
  if (!isValidCursorPayload(updatedAt, entryId)) return null;
  return { updatedAt, id: entryId };
}

// ═══════════════════════════════════════════════════════════════════════
// 兼容层：旧一代单表口径符号（被旧前端 / 旧 service 引用）。
// 一个版本后移除。新旧语义冲突的，保留旧符号并 `@deprecated`，新增 v1.1 符号。
// ═══════════════════════════════════════════════════════════════════════

/** @deprecated 旧一代条目类型（4 类）。v1.1 使用 {@link knowledgeEntryTypeSchema}（5 类）。 */
export const knowledgeTypeSchema = z.enum(['article', 'paper', 'novel', 'inspiration']);
/** @deprecated */
export type KnowledgeType = z.infer<typeof knowledgeTypeSchema>;

/** @deprecated 旧一代录入来源。v1.1 使用 {@link knowledgeOriginSchema}。 */
export const knowledgeSourceSchema = z.enum(['paste', 'manual', 'upload', 'ocr', 'import']);
/** @deprecated */
export type KnowledgeSource = z.infer<typeof knowledgeSourceSchema>;

/** @deprecated 旧一代录入类型输入（auto + 4 类）。 */
export const knowledgeEntryTypeInputSchema = z.enum(['auto', 'article', 'paper', 'novel', 'inspiration']);
/** @deprecated */
export type KnowledgeEntryTypeInput = z.infer<typeof knowledgeEntryTypeInputSchema>;

/** @deprecated 旧一代关联类型。v1.1 使用 {@link knowledgeLinkKindSchema}。 */
export const knowledgeLinkTypeSchema = z.enum(['reference', 'inspiration', 'conflict']);
/** @deprecated */
export type KnowledgeLinkType = z.infer<typeof knowledgeLinkTypeSchema>;

/** @deprecated 旧一代 Markdown 导出模式。 */
export const knowledgeExportModeSchema = z.enum(['single', 'batch', 'by_type', 'by_tag']);
/** @deprecated */
export type KnowledgeExportMode = z.infer<typeof knowledgeExportModeSchema>;

/** @deprecated 旧一代冲突策略。语义与 {@link knowledgeConflictPolicySchema} 一致，复用。 */
export const knowledgeConflictStrategySchema = knowledgeConflictPolicySchema;
/** @deprecated */
export type KnowledgeConflictStrategy = z.infer<typeof knowledgeConflictStrategySchema>;

// ───────────────────────────── 旧一代结构化类型（@deprecated，旧形状） ─────────────────────────────
// v1.1 用 `KnowledgeArticleStructured` 等新类型名；旧前端 / 旧 service 以 `import type {
// ArticleStructured, PaperStructured, ... }` 引用，必须保留旧形状一个版本。

/** @deprecated 旧一代 article 结构化。v1.1 使用 {@link KnowledgeArticleStructured}。 */
export type ArticleStructured = {
  paragraphs: string[];
  key_points: string[];
  summary: string;
  tag_list: string[];
};
/** @deprecated 旧一代 paper 结构化。v1.1 使用 {@link KnowledgePaperStructured}。 */
export type PaperStructured = {
  research_question: string;
  research_method: string;
  core_conclusion: string;
  limitation: string;
  design_insight: string;
};
/** @deprecated 旧一代 novel 结构化（含大纲）。v1.1 使用 {@link KnowledgeNovelStructured}。 */
export type NovelStructured = {
  characters: string[];
  plot_lines: string[];
  narrative_style: string[];
  world_setting: string;
  outline?: NovelOutline;
};
/** @deprecated 旧一代 inspiration 结构化。v1.1 使用 {@link KnowledgeInspirationStructured}。 */
export type InspirationStructured = {
  raw_text: string;
  enriched_text: string;
  related_ids: string[];
};
/** @deprecated 旧一代结构化整体（jsonb record 语义）。v1.1 使用 {@link KnowledgeEntryStructured}。 */
export type KnowledgeStructured = Record<string, unknown>;

// ───────────────────────────── 旧一代大纲符号（@deprecated，旧四维形状） ─────────────────────────────

/** @deprecated 旧一代章节节点。v1.1 使用 {@link knowledgeOutlineChapterSchema}。 */
export const outlineChaptersSchema = z.object({
  title: z.string(),
  summary: z.string(),
  order: z.number().int().positive()
});
/** @deprecated 旧一代情节节点。 */
export const outlinePlotNodesSchema = z.object({
  id: z.string(),
  label: z.string(),
  type: z.enum(['main', 'branch', 'turn'])
});
/** @deprecated 旧一代人物关系。 */
export const outlineCharacterRelationsSchema = z.object({
  a: z.string(),
  b: z.string(),
  relation: z.string(),
  camp: z.string().optional()
});
/** @deprecated 旧一代核心故事线。 */
export const outlineCoreStorylinesSchema = z.object({
  main: z.string(),
  branches: z.array(z.string()),
  hidden: z.array(z.string())
});
/** @deprecated 旧一代 novel 大纲。v1.1 使用 {@link knowledgeOutlineSchema}。 */
export const novelOutlineSchema = z.object({
  chapters: z.array(outlineChaptersSchema),
  plot_nodes: z.array(outlinePlotNodesSchema),
  character_relations: z.array(outlineCharacterRelationsSchema),
  core_storylines: outlineCoreStorylinesSchema
});
/** @deprecated */
export type NovelOutline = z.infer<typeof novelOutlineSchema>;

/** @deprecated 旧一代单表条目（预览/commit 两段式）。v1.1 使用 {@link knowledgeEntryDetailSchema}。 */
export const knowledgeEntrySchema = z.object({
  id,
  author_id: id,
  type: knowledgeTypeSchema,
  title: z.string().min(1).max(KNOWLEDGE_TITLE_MAX),
  source: knowledgeSourceSchema,
  raw_content: z.string(),
  structured: z.record(z.unknown()),
  tags: z.array(z.string().min(1).max(KNOWLEDGE_TAG_NAME_MAX)).max(KNOWLEDGE_TAG_COUNT_MAX),
  links: z.array(id),
  content_hash: z.string().length(64),
  created_at: timestamp,
  updated_at: timestamp
});
/** @deprecated */
export type KnowledgeEntry = z.infer<typeof knowledgeEntrySchema>;

/** @deprecated 旧一代列表项。 */
export const knowledgeEntryListItemSchema = z.object({
  id,
  type: knowledgeTypeSchema,
  title: z.string().min(1).max(KNOWLEDGE_TITLE_MAX),
  tags: z.array(z.string().min(1).max(KNOWLEDGE_TAG_NAME_MAX)).max(KNOWLEDGE_TAG_COUNT_MAX),
  created_at: timestamp
});
/** @deprecated */
export type KnowledgeEntryListItem = z.infer<typeof knowledgeEntryListItemSchema>;

/** @deprecated 旧一代统一录入（生成预览，不落库）。v1.1 使用 {@link knowledgeEntryCreateRequestSchema}。 */
export const createKnowledgeEntryRequestSchema = z.object({
  source: knowledgeSourceSchema,
  type: knowledgeEntryTypeInputSchema,
  title: z.string().min(1).max(KNOWLEDGE_TITLE_MAX).optional(),
  raw_content: z.string().min(1).max(200000)
});
/** @deprecated */
export type CreateKnowledgeEntryRequest = z.infer<typeof createKnowledgeEntryRequestSchema>;

/** @deprecated 旧一代确认入库（预览编辑后提交结构化结果）。 */
export const commitKnowledgeEntryRequestSchema = z.object({
  type: knowledgeTypeSchema,
  title: z.string().min(1).max(KNOWLEDGE_TITLE_MAX),
  source: knowledgeSourceSchema,
  raw_content: z.string().min(1).max(200000),
  structured: z.record(z.unknown()),
  tags: z.array(z.string().min(1).max(KNOWLEDGE_TAG_NAME_MAX)).max(KNOWLEDGE_TAG_COUNT_MAX),
  links: z.array(id).max(KNOWLEDGE_LINK_MAX)
});
/** @deprecated */
export type CommitKnowledgeEntryRequest = z.infer<typeof commitKnowledgeEntryRequestSchema>;

/** @deprecated 旧一代编辑条目。 */
export const updateKnowledgeEntryRequestSchema = z.object({
  title: z.string().min(1).max(KNOWLEDGE_TITLE_MAX).optional(),
  structured: z.record(z.unknown()).optional(),
  tags: z.array(z.string().min(1).max(KNOWLEDGE_TAG_NAME_MAX)).max(KNOWLEDGE_TAG_COUNT_MAX).optional(),
  links: z.array(id).max(KNOWLEDGE_LINK_MAX).optional()
});
/** @deprecated */
export type UpdateKnowledgeEntryRequest = z.infer<typeof updateKnowledgeEntryRequestSchema>;

/** @deprecated 旧一代建立关联。 */
export const linkKnowledgeRequestSchema = z.object({
  target_id: id,
  type: knowledgeLinkTypeSchema
});
/** @deprecated */
export type LinkKnowledgeRequest = z.infer<typeof linkKnowledgeRequestSchema>;

/** @deprecated 旧一代大纲自动提取。 */
export const extractOutlineRequestSchema = z.object({
  novel_id: id
});
/** @deprecated */
export type ExtractOutlineRequest = z.infer<typeof extractOutlineRequestSchema>;

/** @deprecated 旧一代统一检索。 */
export const searchKnowledgeRequestSchema = z.object({
  keyword: z.string().max(KNOWLEDGE_TITLE_MAX).optional(),
  type: knowledgeTypeSchema.optional(),
  tag: z.string().max(KNOWLEDGE_TAG_NAME_MAX).optional(),
  start_time: timestamp.optional(),
  end_time: timestamp.optional(),
  page: z.coerce.number().int().positive().default(1),
  page_size: z.coerce.number().int().positive().max(100).default(20)
});
/** @deprecated */
export type SearchKnowledgeRequest = z.infer<typeof searchKnowledgeRequestSchema>;

/** @deprecated 旧一代检索响应。 */
export const searchKnowledgeResponseSchema = z.object({
  total: z.number().int().nonnegative(),
  items: z.array(knowledgeEntryListItemSchema)
});
/** @deprecated */
export type SearchKnowledgeResponse = z.infer<typeof searchKnowledgeResponseSchema>;

/** @deprecated 旧一代 Markdown 导出请求。 */
export const exportKnowledgeMarkdownRequestSchema = z.object({
  mode: knowledgeExportModeSchema,
  entry_ids: z.array(id).max(100).optional(),
  type: knowledgeTypeSchema.optional(),
  tag: z.string().max(KNOWLEDGE_TAG_NAME_MAX).optional()
});
/** @deprecated */
export type ExportKnowledgeMarkdownRequest = z.infer<typeof exportKnowledgeMarkdownRequestSchema>;

/** @deprecated 旧一代 Markdown 导出响应。 */
export const exportKnowledgeMarkdownResponseSchema = z.object({
  mode: knowledgeExportModeSchema,
  file_name: z.string().optional(),
  content: z.string().optional(),
  zip_base64: z.string().optional(),
  total: z.number().int().nonnegative(),
  summary: z.array(z.string()).optional()
});
/** @deprecated */
export type ExportKnowledgeMarkdownResponse = z.infer<typeof exportKnowledgeMarkdownResponseSchema>;

/** @deprecated 旧一代导入预览条目。 */
export const importPreviewItemSchema = z.object({
  file_name: z.string(),
  title: z.string(),
  type: knowledgeTypeSchema,
  content: z.string(),
  conflict: z.enum(['identical', 'name_collision', 'new'])
});
/** @deprecated */
export type ImportPreviewItem = z.infer<typeof importPreviewItemSchema>;

/** @deprecated 旧一代导入预览请求。 */
export const importKnowledgePreviewRequestSchema = z.object({
  files: z.array(z.object({ file_name: z.string(), content: z.string() })).min(1).max(50),
  target_type: knowledgeTypeSchema
});
/** @deprecated */
export type ImportKnowledgePreviewRequest = z.infer<typeof importKnowledgePreviewRequestSchema>;

/** @deprecated 旧一代导入预览响应。 */
export const importKnowledgePreviewResponseSchema = z.object({
  items: z.array(importPreviewItemSchema)
});
/** @deprecated */
export type ImportKnowledgePreviewResponse = z.infer<typeof importKnowledgePreviewResponseSchema>;

/** @deprecated 旧一代确认导入。 */
export const importKnowledgeRequestSchema = z.object({
  items: z
    .array(
      z.object({ file_name: z.string(), title: z.string(), type: knowledgeTypeSchema, content: z.string() })
    )
    .min(1)
    .max(50),
  target_type: knowledgeTypeSchema,
  conflict_strategy: knowledgeConflictStrategySchema
});
/** @deprecated */
export type ImportKnowledgeRequest = z.infer<typeof importKnowledgeRequestSchema>;

/** @deprecated 旧一代导入结果。 */
export const importKnowledgeResultSchema = z.object({
  total: z.number().int().nonnegative(),
  success: z.number().int().nonnegative(),
  failed: z.number().int().nonnegative(),
  failed_items: z.array(z.object({ file_name: z.string(), reason: z.string() })),
  created: z.number().int().nonnegative(),
  updated: z.number().int().nonnegative()
});
/** @deprecated */
export type ImportKnowledgeResult = z.infer<typeof importKnowledgeResultSchema>;

/** @deprecated 旧一代单文件格式校验请求。 */
export const validateKnowledgeMarkdownRequestSchema = z.object({
  file_name: z.string(),
  content: z.string()
});
/** @deprecated */
export type ValidateKnowledgeMarkdownRequest = z.infer<typeof validateKnowledgeMarkdownRequestSchema>;

/** @deprecated 旧一代单文件格式校验响应。 */
export const validateKnowledgeMarkdownResponseSchema = z.object({
  valid: z.boolean(),
  reason: z.string().optional()
});
/** @deprecated */
export type ValidateKnowledgeMarkdownResponse = z.infer<typeof validateKnowledgeMarkdownResponseSchema>;

// 旧一代结构化结果（jsonb 语义）—— 保留为 `@deprecated`，与 v1.1 同名符号语义不同。
// 说明：旧一代 `articleStructuredSchema` / `paperStructuredSchema` / `novelStructuredSchema` /
// `inspirationStructuredSchema` / `novelOutlineSchema` 等仅被旧一代 `knowledge.ts` 内部使用，
// 未被外部引用，v1.1 已按 §3.5 重定义为新语义（同名）。此处不再重复导出旧定义。
