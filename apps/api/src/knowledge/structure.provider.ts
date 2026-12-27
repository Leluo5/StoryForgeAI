import { Injectable } from '@nestjs/common';
import {
  articleStructuredSchema,
  settingStructuredSchema,
  paperStructuredSchema,
  novelStructuredSchema,
  inspirationStructuredSchema,
  characterStructuredSchema,
  plotTemplateStructuredSchema,
  referenceWorkStructuredSchema,
  techniqueStructuredSchema,
  readerFeedbackStructuredSchema,
  timelineStructuredSchema,
  type KnowledgeEntryStructured,
  type KnowledgeEntryType,
  type KnowledgePaperStructured,
  type KnowledgeNovelStructured,
  type KnowledgeInspirationStructured,
  type KnowledgeCharacterStructured,
  type KnowledgePlotTemplateStructured,
  type KnowledgeReferenceWorkStructured,
  type KnowledgeTechniqueStructured,
  type KnowledgeReaderFeedbackStructured,
  type KnowledgeTimelineStructured,
  type KnowledgeArticleStructured
} from '@storyforge/contracts';

// ============================================================================
// M3c-3 知识库 · T10 分块与结构化合并（F2 §5.3 步骤 2-4 + 11 类扩展 R05）
//
// 本文件定义：
//   - `chunkText`：原始文本按段落 / 标题层级 / 章节切分为块（纯函数，确定性）
//   - `STRUCTURED_SCHEMAS`：按 entry_type 取 11 类结构化 schema（R05 t2 机制）
//   - `isStructuredComplete`：必填字段缺失判定（降级口径 06 §3.1）
//   - `mergeStructured`：多个块的结构化结果合并去重（纯函数，确定性）
//   - `KnowledgeStructureProvider`：端口接口（真实模型实现由 structure.llm.ts 提供）
//   - `MockKnowledgeStructureProvider`：确定性 Mock 实现（11 类各一条正例）
//
// 算法依据 F2 §5.3 / 06-设计更新 §八-6：
//   步骤2 分块：单块 ≤6000 字符，相邻重叠 200 字符；小说按章节标题优先切分。
//   步骤4 合并：段落按 order 排序拼接去重；情节脉络按 summary 去重；
//              情节模板节拍按 order 排序去重；灵感关联 id 去重并截断至 3 条；
//              核心观点/标签去重并限长；五要素取信息量最大者。
//   必填缺失：合并结果不满足对应 schema → structure_status='failed'（handler 层写入）。
// ============================================================================

/** 分块参数（与 F2 §5.3 一致） */
export const STRUCTURE_CHUNK_MAX = 6000;
export const STRUCTURE_CHUNK_OVERLAP = 200;
/** 单次作业最大处理字符数（F2 §5.3 末段） */
export const STRUCTURE_MAX_INPUT_CHARS = 8_000_000;

/** 结构化管线输入：条目原文 + 上下文 */
export interface StructureInput {
  entryId: string;
  rawContent: string;
  entryType: KnowledgeEntryType;
  title?: string;
  /** 已有关联条目文本（供灵感补充上下文） */
  relatedContexts?: string[];
  /**
   * 模型配置中心 P3 收敛子项：逐请求模型覆盖（knowledge_agent scope 解析结果）。
   * 可选：未传（开关关闭 / 解析失败 / Mock）沿用既有 env 静态模型，零行为变化。
   */
  model?: string;
  /**
   * 模型配置中心 P3b：cURL 条目逐请求 chat 覆盖（CurlOpenAiChatClient.chat.bind）。
   * 可选：优先于 provider 单例 chat，仅覆盖当前调用；未传沿用既有依赖，零行为变化。
   */
  chatOverride?: (input: { system: string; user: string; model?: string }) => Promise<string>;
}

/** 分块结果：文本 + 类型 + 顺序 + 结构化输出 */
export interface StructureBlock {
  text: string;
  type: KnowledgeEntryType;
  order: number;
  /** 该块经结构化产生的局部结构（真实实现注入） */
  structured: KnowledgeEntryStructured;
  /** novel 章节标题块标记（合并阶段用于章节边界） */
  chapterBoundary?: boolean;
}

/** 结构化管线输出：合并后的结构化结果 + 块数 */
export interface StructuredResult {
  structured: KnowledgeEntryStructured;
  blockCount: number;
  /** 合并过程中的警告（如标签超限截断） */
  warnings: string[];
}

/**
 * 端口：结构化 Provider。
 * `structure(entry)` 返回合并后的结构化结果；异常向上抛业务错误码。
 */
export interface KnowledgeStructureProvider {
  structure(entry: StructureInput): Promise<StructuredResult>;
}

export const KNOWLEDGE_STRUCTURE_PROVIDER = Symbol('KNOWLEDGE_STRUCTURE_PROVIDER');

// ───────────────────────────── 分块纯函数 ─────────────────────────────

/** 标题层级检测：`#`~`###` 开头 */
const HEADING_RE = /^(#{1,3})\s+(.+)$/;
/** 小说章节标题：第 X 章 / Chapter X / 卷一 */
const NOVEL_CHAPTER_RE = /^(第\s*[一二三四五六七八九十百千万0-9]+\s*[章节]|Chapter\s+\d+|卷一|卷[一二三四五六七八九十]+)\b/i;

/**
 * 按空行 / 标题 / 章节切分原始文本为块（确定性纯函数）。
 *
 * 依据 F2 §5.3 步骤2：按空行/段落切分，单块 ≤6000 字符，相邻块重叠 200 字符；
 * 小说按章节标题优先切分。每个段落独立成块（超长段落由 splitLongText 再切），
 * 这样合并去重（mergeStructured）保留原文顺序且不丢失内容。
 */
export function chunkText(rawContent: string, input: StructureInput): StructureBlock[] {
  if (!rawContent) return [];

  const isNovel = input.entryType === 'novel';
  const paragraphs = splitParagraphs(rawContent);

  const blocks: StructureBlock[] = [];
  let order = 0;
  for (const para of paragraphs) {
    const trimmed = para.trim();
    // novel 章节标题作为独立块边界（F2 §5.3 步骤2）
    const isChapterBoundary = isNovel && NOVEL_CHAPTER_RE.test(trimmed);
    const pieces = splitLongText(trimmed);
    for (const piece of pieces) {
      blocks.push({
        text: piece,
        type: input.entryType,
        order: order++,
        // 标记是否为章节边界块（供合并阶段参考）
        structured: fallbackStructured(input.entryType),
        chapterBoundary: isChapterBoundary
      });
    }
  }
  return blocks;
}

/** 按空行分段 */
function splitParagraphs(text: string): string[] {
  return text
    .split(/\n{2,}/)
    .map((p) => p.trim())
    .filter(Boolean);
}

/** 超长文本按 STRUCTURE_CHUNK_MAX 切分，相邻重叠 STRUCTURE_CHUNK_OVERLAP */
function splitLongText(text: string): string[] {
  if (text.length <= STRUCTURE_CHUNK_MAX) return [text];
  const pieces: string[] = [];
  let start = 0;
  while (start < text.length) {
    const end = Math.min(start + STRUCTURE_CHUNK_MAX, text.length);
    pieces.push(text.slice(start, end));
    if (end >= text.length) break;
    start = end - STRUCTURE_CHUNK_OVERLAP;
  }
  return pieces;
}

// ───────────────────────────── 合并纯函数 ─────────────────────────────

/** 文本归一化（去空白、去标点、小写）用于去重比较 */
function normalizeText(s: string): string {
  return s.replace(/\s+/g, '').replace(/[，。！？；：、,.!?;:()（）"'“”]/g, '').toLowerCase();
}

/** 判断字符串信息量（长度作为信息量代理） */
function infoScore(s: string): number {
  return s.length;
}

/** 截断到 max 字符（不补省略号，保持确定性） */
function clampText(s: string, max: number): string {
  return s.length > max ? s.slice(0, max) : s;
}

/** 循环重复文本以补足最小长度（确定性；用于摘要/背景等 min 约束） */
function padMin(s: string, min: number, max: number): string {
  const base = clampText(s || '', max);
  if (!base) return '';
  let out = base;
  while (out.length < min) {
    out = clampText(`${out}${base}`, max);
  }
  return out;
}

// ───────────────────────────── 11 类 schema 映射（R05 t2） ─────────────────────────────

/**
 * 按 `entry_type` 取对应结构化 schema（真源：packages/contracts/src/knowledge.ts §3.5）。
 * 每类一个 schema；新增类型只需在此登记，无需改 switch。
 */
export const STRUCTURED_SCHEMAS: Record<KnowledgeEntryType, { safeParse: (v: unknown) => { success: boolean } }> = {
  article: articleStructuredSchema,
  setting: settingStructuredSchema,
  paper: paperStructuredSchema,
  novel: novelStructuredSchema,
  inspiration: inspirationStructuredSchema,
  character: characterStructuredSchema,
  plot_template: plotTemplateStructuredSchema,
  reference_work: referenceWorkStructuredSchema,
  technique: techniqueStructuredSchema,
  reader_feedback: readerFeedbackStructuredSchema,
  timeline: timelineStructuredSchema
};

/**
 * 每类的必填字段（06-设计更新 §3.1 降级口径的判定依据）：
 * 既覆盖契约中 min≥1 / min 长度约束的字段，也覆盖契约仅 max 约束
 * 但业务上必须有内容的字段（如 novel.plot_lines、inspiration.raw_text）。
 * 值为数组时要求长度 > 0，为字符串时要求 trim 后非空。
 */
const REQUIRED_FIELDS: Record<KnowledgeEntryType, string[]> = {
  article: ['paragraphs', 'key_points', 'summary'],
  setting: ['paragraphs', 'key_points', 'summary'],
  paper: ['research_question', 'research_method', 'core_conclusion', 'limitation', 'design_insight'],
  novel: ['plot_lines'],
  inspiration: ['raw_text', 'enriched_text'],
  character: ['name', 'personality', 'background'],
  plot_template: ['structure_name', 'description', 'beats'],
  reference_work: ['work_title'],
  technique: ['technique_name', 'description'],
  reader_feedback: ['source'],
  timeline: ['title']
};

/**
 * 必填缺失判定（06-设计更新 §3.1 降级口径）：
 * 1) 合并结果按 entry_type 取对应 schema 校验（越界 / 缺必填键 → 不通过）；
 * 2) 逐条检查必填字段是否有内容（空串 / 空集合视为缺失）。
 * 两者都通过 → true；任一不通过 → false，由 handler 落 `structure_status='failed'`。
 */
/**
 * 按 entry_type 校验结构化结果是否满足对应 schema（真源：contracts knowledge.ts）。
 * 单类 schema 是 `.strict()` 且不含 `entry_type`（判别键只存在于 union 分支），
 * 因此校验前先剥离判别键；union 层面的判别由 `structured.entry_type` 承担。
 */
export function isStructuredValid(structured: KnowledgeEntryStructured): boolean {
  const schema = STRUCTURED_SCHEMAS[structured.entry_type] as { safeParse: (v: unknown) => { success: boolean } };
  const { entry_type: _omit, ...rest } = structured;
  void _omit;
  return schema.safeParse(rest).success;
}

/**
 * 必填缺失判定（06-设计更新 §3.1 降级口径）：
 * 1) 合并结果按 entry_type 取对应 schema 校验（越界 / 缺必填键 → 不通过）；
 * 2) 逐条检查必填字段是否有内容（空串 / 空集合视为缺失）。
 * 两者都通过 → true；任一不通过 → false，由 handler 落 `structure_status='failed'`。
 */
export function isStructuredComplete(structured: KnowledgeEntryStructured): boolean {
  if (!isStructuredValid(structured)) return false;

  const record = structured as unknown as Record<string, unknown>;
  for (const field of REQUIRED_FIELDS[structured.entry_type] ?? []) {
    const value = record[field];
    if (Array.isArray(value)) {
      if (value.length === 0) return false;
    } else if (typeof value === 'string') {
      if (!value.trim()) return false;
    } else if (value === undefined || value === null) {
      return false;
    }
  }
  return true;
}

/** 生成指定类型的兜底（降级）结构：必填字段用空值占位，空集合一律 `[]` */
export function emptyStructured(type: KnowledgeEntryType): KnowledgeEntryStructured {
  switch (type) {
    case 'article':
      return { entry_type: 'article', paragraphs: [], key_points: [], summary: '', tag_list: [] };
    case 'setting':
      return { entry_type: 'setting', paragraphs: [], key_points: [], summary: '', tag_list: [] };
    case 'paper':
      return {
        entry_type: 'paper',
        research_question: '',
        research_method: '',
        core_conclusion: '',
        limitation: '',
        design_insight: ''
      };
    case 'novel':
      return { entry_type: 'novel', characters: [], plot_lines: [], narrative_style: [], world_setting: '' };
    case 'inspiration':
      return { entry_type: 'inspiration', raw_text: '', enriched_text: '', related_ids: [] };
    case 'character':
      return {
        entry_type: 'character',
        name: '',
        identity: '',
        personality: [],
        background: '',
        relationships: []
      };
    case 'plot_template':
      return { entry_type: 'plot_template', structure_name: '', description: '', beats: [] };
    case 'reference_work':
      return {
        entry_type: 'reference_work',
        work_title: '',
        strengths: [],
        weaknesses: [],
        key_techniques: [],
        takeaways: []
      };
    case 'technique':
      return {
        entry_type: 'technique',
        technique_name: '',
        description: '',
        steps: [],
        examples: [],
        common_mistakes: []
      };
    case 'reader_feedback':
      return {
        entry_type: 'reader_feedback',
        source: '',
        positive_points: [],
        negative_points: [],
        action_suggestions: []
      };
    case 'timeline':
      return { entry_type: 'timeline', title: '', events: [], scope: 'other' };
  }
}

/** 块结构化失败 / 必填缺失时的兜底结构（与 emptyStructured 同形，语义上表示降级） */
export function fallbackStructured(type: KnowledgeEntryType): KnowledgeEntryStructured {
  return emptyStructured(type);
}

/**
 * 生成指定类型的完整结构（Mock 正例用，确定性）：
 * 必填字段有值、数组非空、摘要类满足 min 长度，可直接通过对应 schema 校验。
 */
export function completeStructured(type: KnowledgeEntryType, blocks: StructureBlock[], input: StructureInput): KnowledgeEntryStructured {
  const texts = blocks.map((b) => b.text.trim()).filter(Boolean);
  const first = texts[0] ?? '';
  const title = input.title?.trim() || '';

  switch (type) {
    case 'article':
    case 'setting': {
      const paragraphs = texts.slice(0, 10).map((t, i) => ({ order: i + 1, content: t }));
      const keyPoints = dedupeTrimmed(texts.map((t) => clampText(t, 120)), 8);
      while (keyPoints.length < 3) keyPoints.push(`要点${keyPoints.length + 1}`);
      return {
        entry_type: type,
        paragraphs,
        key_points: keyPoints.slice(0, 8),
        summary: padMin(concatMin(texts, 100), 100, 300),
        tag_list: title ? [clampText(title, 64)] : []
      };
    }
    case 'paper':
      return {
        entry_type: 'paper',
        research_question: clampText(first || `研究问题（${input.entryId}）`, 20_000),
        research_method: clampText(texts[1] ?? (first || '方法'), 20_000),
        core_conclusion: clampText(texts[2] ?? (first || '核心结论'), 20_000),
        limitation: clampText(texts[3] ?? (first || '局限'), 20_000),
        design_insight: clampText(texts[4] ?? (first || '设计启发'), 20_000)
      };
    case 'novel': {
      const plotLines: { type: 'main' | 'branch'; summary: string }[] = texts.slice(0, 20).map((t, i) => ({
        type: i === 0 ? 'main' : 'branch',
        summary: clampText(t, 20_000)
      }));
      return {
        entry_type: 'novel',
        characters: [],
        plot_lines: plotLines,
        narrative_style: [],
        world_setting: padMin(clampText(title || concatMin(texts, 100), 100), 100, 20_000)
      };
    }
    case 'inspiration': {
      const raw = concatMax(texts, 20_000);
      return {
        entry_type: 'inspiration',
        raw_text: raw,
        enriched_text: raw,
        related_ids: []
      };
    }
    case 'character':
      return {
        entry_type: 'character',
        name: clampText(title || '未命名角色', 120),
        identity: clampText(title || '身份', 120),
        personality: ['坚韧', '敏锐', '内敛'],
        background: padMin(texts[0] ?? '背景', 100, 400),
        relationships: []
      };
    case 'plot_template':
      return {
        entry_type: 'plot_template',
        structure_name: clampText(title || '情节模板', 120),
        description: clampText(concatMax(texts, 20_000), 20_000),
        beats: texts.slice(0, 10).map((t, i) => ({
          name: clampText(t || `节拍${i + 1}`, 120),
          order: i + 1,
          description: clampText(t, 20_000)
        }))
      };
    case 'reference_work':
      return {
        entry_type: 'reference_work',
        work_title: clampText(title || '对标作品', 120),
        strengths: texts.slice(0, 10).map((t) => clampText(t, 120)),
        weaknesses: [],
        key_techniques: [],
        takeaways: []
      };
    case 'technique':
      return {
        entry_type: 'technique',
        technique_name: clampText(title || '技法', 120),
        description: clampText(concatMax(texts, 20_000), 20_000),
        steps: texts.slice(0, 10).map((t) => clampText(t, 20_000)),
        examples: [],
        common_mistakes: []
      };
    case 'reader_feedback':
      return {
        entry_type: 'reader_feedback',
        source: clampText(title || '读者反馈', 120),
        positive_points: texts.slice(0, 10).map((t) => clampText(t, 20_000)),
        negative_points: [],
        action_suggestions: []
      };
    case 'timeline':
      return {
        entry_type: 'timeline',
        title: clampText(title || '时间线', 120),
        events: texts.slice(0, 50).map((t, i) => ({ date_or_order: `第${i + 1}段`, event: clampText(t, 20_000) })),
        scope: 'creation'
      };
  }
}

/** 取信息量最大的段落文本，拼接至不少于 min 字符 */
function concatMin(texts: string[], min: number): string {
  let out = '';
  for (const t of texts) {
    out = out ? `${out}\n${t}` : t;
    if (out.length >= min) break;
  }
  return out;
}

/** 全部文本拼接，截断到 max 字符 */
function concatMax(texts: string[], max: number): string {
  return clampText(texts.join('\n'), max);
}

/** 归一化去重（保留出现顺序）并限长 */
function dedupeTrimmed(items: string[], max: number): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const it of items) {
    const v = it.trim();
    if (!v) continue;
    const key = normalizeText(v);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(v);
    if (out.length >= max) break;
  }
  return out;
}

/**
 * 合并多个块的结构化结果（确定性纯函数，保留原文顺序）。
 * 11 类按 entry_type 分派；每类实现各自去重/排序/截断规则。
 */
export function mergeStructured(blocks: StructureBlock[], input: StructureInput): StructuredResult {
  const warnings: string[] = [];
  const type = input.entryType;

  switch (type) {
    case 'paper':
      return mergePaper(blocks, warnings);
    case 'novel':
      return mergeNovel(blocks, warnings);
    case 'inspiration':
      return mergeInspiration(blocks, warnings);
    case 'character':
      return mergeCharacter(blocks, warnings, input);
    case 'plot_template':
      return mergePlotTemplate(blocks, warnings, input);
    case 'reference_work':
      return mergeReferenceWork(blocks, warnings, input);
    case 'technique':
      return mergeTechnique(blocks, warnings, input);
    case 'reader_feedback':
      return mergeReaderFeedback(blocks, warnings, input);
    case 'timeline':
      return mergeTimeline(blocks, warnings, input);
    case 'setting':
    case 'article':
    default:
      return mergeArticleLike(blocks, type, warnings);
  }
}

/** 合并文章 / 设定集（段落按 order 排序去重 + 核心观点去重 + 标签去重限 20） */
function mergeArticleLike(blocks: StructureBlock[], type: 'article' | 'setting', warnings: string[]): StructuredResult {  const seenParagraphs = new Set<string>();
  const paragraphs: { order: number; content: string; summary?: string }[] = [];
  const keyPoints: string[] = [];
  const tags: string[] = [];
  const settingItems: { name: string; content: string; category?: string }[] = [];
  const seenItems = new Set<string>();
  let summary = '';

  const rawParagraphs: { order: number; content: string; summary?: string }[] = [];
  for (const block of blocks) {
    const s = block.structured;
    if (s.entry_type !== type) continue;
    const a = s as KnowledgeArticleStructured & { setting_items?: { name: string; content: string; category?: string }[] };
    for (const p of a.paragraphs ?? []) {
      rawParagraphs.push({ order: p.order, content: p.content, ...(p.summary ? { summary: p.summary } : {}) });
    }
    for (const kp of a.key_points ?? []) keyPoints.push(kp);
    for (const tag of a.tag_list ?? []) tags.push(tag);
    if (infoScore(a.summary) > infoScore(summary)) summary = a.summary;
    for (const item of a.setting_items ?? []) {
      const key = normalizeText(item.name);
      if (seenItems.has(key)) continue;
      seenItems.add(key);
      settingItems.push({ name: item.name, content: item.content, ...(item.category ? { category: item.category } : {}) });
    }
  }

  // 规则1：paragraphs 按 order 排序后顺序拼接，重复项去重，并按最终顺序重编 order
  const ordered = rawParagraphs.slice().sort((a, b) => a.order - b.order);
  for (const p of ordered) {
    const key = normalizeText(p.content);
    if (seenParagraphs.has(key)) continue;
    seenParagraphs.add(key);
    paragraphs.push({ order: paragraphs.length + 1, content: p.content, ...(p.summary ? { summary: p.summary } : {}) });
  }

  // 核心观点去重限 8；不足 3 条时补足到契约下限（article/setting key_points.min(3)）。
  // 补足顺序：先用段落文本（跳过与已有核心观点归一化重复的），再用派生要点兜底，
  // 避免单段内容时 key_points 仅 1 条导致契约校验失败降级（06-设计更新 §3.2 数量口径）。
  const kpDeduped = dedupeTrimmed(keyPoints, 8);
  while (kpDeduped.length < 3) {
    const kpKey = new Set(kpDeduped.map((x) => normalizeText(x)));
    const fill =
      paragraphs.map((p) => clampText(p.content, 120)).find((x) => x && !kpKey.has(normalizeText(x))) ??
      `要点${kpDeduped.length + 1}`;
    if (!fill) break;
    kpDeduped.push(fill);
  }

  // 标签并集限制 ≤20
  const tagsDeduped = dedupeTrimmed(tags, 20);
  if (tagsDeduped.length < tags.length) warnings.push('TAGS_TRUNCATED');

  // 摘要取信息量最大者，不足 100 字时用段落文本补足
  const mergedSummary = padMin(summary || concatMax(paragraphs.map((p) => p.content), 300), 100, 300);

  const base = {
    paragraphs,
    key_points: kpDeduped,
    summary: mergedSummary,
    tag_list: tagsDeduped
  };

  const structured: KnowledgeEntryStructured =
    type === 'setting'
      ? { entry_type: 'setting', ...base, ...(settingItems.length ? { setting_items: settingItems } : {}) }
      : { entry_type: 'article', ...base };

  return {
    structured,
    blockCount: blocks.length,
    warnings
  };
}

/** 合并论文（五要素取信息量最大者） */
function mergePaper(blocks: StructureBlock[], warnings: string[]): StructuredResult {
  let researchQuestion = '';
  let researchMethod = '';
  let coreConclusion = '';
  let limitation = '';
  let designInsight = '';

  for (const block of blocks) {
    const s = block.structured;
    if (s.entry_type !== 'paper') continue;
    const p = s as KnowledgePaperStructured;
    if (infoScore(p.research_question) > infoScore(researchQuestion)) researchQuestion = p.research_question;
    if (infoScore(p.research_method) > infoScore(researchMethod)) researchMethod = p.research_method;
    if (infoScore(p.core_conclusion) > infoScore(coreConclusion)) coreConclusion = p.core_conclusion;
    if (infoScore(p.limitation) > infoScore(limitation)) limitation = p.limitation;
    if (infoScore(p.design_insight) > infoScore(designInsight)) designInsight = p.design_insight;
  }

  return {
    structured: {
      entry_type: 'paper',
      research_question: researchQuestion,
      research_method: researchMethod,
      core_conclusion: coreConclusion,
      limitation,
      design_insight: designInsight
    },
    blockCount: blocks.length,
    warnings
  };
}

/** 合并小说（角色按名称合并 + 情节脉络按 summary 去重 + 叙事风格/世界设定取信息量最大） */
function mergeNovel(blocks: StructureBlock[], warnings: string[]): StructuredResult {
  const characters: { name: string; description: string; relationships?: string[] }[] = [];
  const seenChars = new Map<string, number>();
  const plotLines: { type: 'main' | 'branch' | 'hidden'; summary: string; key_events?: string[] }[] = [];
  const seenPlots = new Set<string>();
  const styles: string[] = [];
  let worldSetting = '';

  for (const block of blocks) {
    const s = block.structured;
    if (s.entry_type !== 'novel') continue;
    const n = s as KnowledgeNovelStructured;
    for (const ch of n.characters ?? []) {
      const key = normalizeText(ch.name);
      if (!key) continue;
      if (seenChars.has(key)) {
        const idx = seenChars.get(key)!;
        const existing = characters[idx];
        if (!existing) continue;
        if (ch.description.length > existing.description.length) existing.description = ch.description;
      } else {
        seenChars.set(key, characters.length);
        characters.push({
          name: ch.name,
          description: ch.description,
          ...(ch.relationships?.length ? { relationships: ch.relationships } : {})
        });
      }
    }
    // 规则2：plot_lines 按 summary 去重
    for (const line of n.plot_lines ?? []) {
      const key = normalizeText(line.summary);
      if (!key || seenPlots.has(key)) continue;
      seenPlots.add(key);
      plotLines.push({ type: line.type, summary: line.summary, ...(line.key_events?.length ? { key_events: line.key_events } : {}) });
    }
    for (const st of n.narrative_style ?? []) styles.push(st);
    if (infoScore(n.world_setting) > infoScore(worldSetting)) worldSetting = n.world_setting;
  }

  return {
    structured: {
      entry_type: 'novel',
      characters,
      plot_lines: plotLines,
      narrative_style: dedupeTrimmed(styles, 50),
      world_setting: worldSetting
    },
    blockCount: blocks.length,
    warnings
  };
}

/** 合并灵感（原文/补全取信息量最大 + related_ids 去重并截断至 3 条） */
function mergeInspiration(blocks: StructureBlock[], warnings: string[]): StructuredResult {
  let rawText = '';
  let enrichedText = '';
  const relatedIds: string[] = [];
  const seen = new Set<string>();

  for (const block of blocks) {
    const s = block.structured;
    if (s.entry_type !== 'inspiration') continue;
    const ins = s as KnowledgeInspirationStructured;
    if (infoScore(ins.raw_text) > infoScore(rawText)) rawText = ins.raw_text;
    if (infoScore(ins.enriched_text) > infoScore(enrichedText)) enrichedText = ins.enriched_text;
    // 规则4：related_ids 去重
    for (const id of ins.related_ids ?? []) {
      if (seen.has(id)) continue;
      seen.add(id);
      relatedIds.push(id);
    }
  }

  const trimmed = relatedIds.slice(0, 3);
  if (trimmed.length < relatedIds.length) warnings.push('RELATED_IDS_TRUNCATED');

  return {
    structured: {
      entry_type: 'inspiration',
      raw_text: rawText,
      enriched_text: enrichedText || rawText,
      related_ids: trimmed
    },
    blockCount: blocks.length,
    warnings
  };
}

/** 合并角色档案（姓名/身份取信息量最大 + 性格与关系去重） */
function mergeCharacter(blocks: StructureBlock[], warnings: string[], input: StructureInput): StructuredResult {
  let name = '';
  let identity = '';
  const personalities: string[] = [];
  let background = '';
  const relationships: { target: string; relation: string }[] = [];
  const seenRel = new Set<string>();

  for (const block of blocks) {
    const s = block.structured;
    if (s.entry_type !== 'character') continue;
    const c = s as KnowledgeCharacterStructured;
    if (infoScore(c.name) > infoScore(name)) name = c.name;
    if (infoScore(c.identity) > infoScore(identity)) identity = c.identity;
    for (const p of c.personality ?? []) personalities.push(p);
    if (infoScore(c.background) > infoScore(background)) background = c.background;
    for (const r of c.relationships ?? []) {
      const key = `${normalizeText(r.target)}|${normalizeText(r.relation)}`;
      if (seenRel.has(key)) continue;
      seenRel.add(key);
      relationships.push({ target: r.target, relation: r.relation });
    }
  }

  return {
    structured: {
      entry_type: 'character',
      name: name || input.title?.trim() || '',
      identity,
      personality: dedupeTrimmed(personalities, 8),
      background,
      relationships
    },
    blockCount: blocks.length,
    warnings
  };
}

/** 合并情节模板（结构名/描述取信息量最大 + 节拍按 order 排序去重） */
function mergePlotTemplate(blocks: StructureBlock[], warnings: string[], input: StructureInput): StructuredResult {
  let structureName = '';
  let description = '';
  const beats: { name: string; order: number; description: string; purpose?: string }[] = [];
  const seenBeats = new Set<string>();
  const genres: string[] = [];

  for (const block of blocks) {
    const s = block.structured;
    if (s.entry_type !== 'plot_template') continue;
    const p = s as KnowledgePlotTemplateStructured;
    if (infoScore(p.structure_name) > infoScore(structureName)) structureName = p.structure_name;
    if (infoScore(p.description) > infoScore(description)) description = p.description;
    for (const b of p.beats ?? []) {
      const key = normalizeText(b.name);
      if (!key || seenBeats.has(key)) continue;
      seenBeats.add(key);
      beats.push({ name: b.name, order: b.order, description: b.description, ...(b.purpose ? { purpose: b.purpose } : {}) });
    }
    for (const g of p.applicable_genres ?? []) genres.push(g);
  }

  // 规则3：beats 按 order 排序后去重，并按最终顺序重编 order
  const sorted = beats.slice().sort((a, b) => a.order - b.order);
  const normalized = sorted.map((b, i) => ({ ...b, order: i + 1 }));

  return {
    structured: {
      entry_type: 'plot_template',
      structure_name: structureName || input.title?.trim() || '',
      description,
      beats: normalized,
      ...(genres.length ? { applicable_genres: dedupeTrimmed(genres, 20) } : {})
    },
    blockCount: blocks.length,
    warnings
  };
}

/** 合并对标作品（作品名取信息量最大 + 四类要点去重限 50） */
function mergeReferenceWork(blocks: StructureBlock[], warnings: string[], input: StructureInput): StructuredResult {
  let workTitle = '';
  const strengths: string[] = [];
  const weaknesses: string[] = [];
  const keyTechniques: string[] = [];
  const takeaways: string[] = [];
  const genres: string[] = [];

  for (const block of blocks) {
    const s = block.structured;
    if (s.entry_type !== 'reference_work') continue;
    const r = s as KnowledgeReferenceWorkStructured;
    if (infoScore(r.work_title) > infoScore(workTitle)) workTitle = r.work_title;
    for (const x of r.strengths ?? []) strengths.push(x);
    for (const x of r.weaknesses ?? []) weaknesses.push(x);
    for (const x of r.key_techniques ?? []) keyTechniques.push(x);
    for (const x of r.takeaways ?? []) takeaways.push(x);
    for (const x of r.genre ?? []) genres.push(x);
  }

  return {
    structured: {
      entry_type: 'reference_work',
      work_title: workTitle || input.title?.trim() || '',
      strengths: dedupeTrimmed(strengths, 50),
      weaknesses: dedupeTrimmed(weaknesses, 50),
      key_techniques: dedupeTrimmed(keyTechniques, 50),
      takeaways: dedupeTrimmed(takeaways, 50),
      ...(genres.length ? { genre: dedupeTrimmed(genres, 20) } : {})
    },
    blockCount: blocks.length,
    warnings
  };
}

/** 合并写作技法（技法名/描述取信息量最大 + 步骤/示例/常见误区去重限 50） */
function mergeTechnique(blocks: StructureBlock[], warnings: string[], input: StructureInput): StructuredResult {
  let techniqueName = '';
  let description = '';
  const steps: string[] = [];
  const examples: string[] = [];
  const mistakes: string[] = [];
  const scenes: string[] = [];

  for (const block of blocks) {
    const s = block.structured;
    if (s.entry_type !== 'technique') continue;
    const t = s as KnowledgeTechniqueStructured;
    if (infoScore(t.technique_name) > infoScore(techniqueName)) techniqueName = t.technique_name;
    if (infoScore(t.description) > infoScore(description)) description = t.description;
    for (const x of t.steps ?? []) steps.push(x);
    for (const x of t.examples ?? []) examples.push(x);
    for (const x of t.common_mistakes ?? []) mistakes.push(x);
    for (const x of t.applicable_scenes ?? []) scenes.push(x);
  }

  return {
    structured: {
      entry_type: 'technique',
      technique_name: techniqueName || input.title?.trim() || '',
      description,
      steps: dedupeTrimmed(steps, 50),
      examples: dedupeTrimmed(examples, 50),
      common_mistakes: dedupeTrimmed(mistakes, 50),
      ...(scenes.length ? { applicable_scenes: dedupeTrimmed(scenes, 20) } : {})
    },
    blockCount: blocks.length,
    warnings
  };
}

/** 合并读者反馈（来源取信息量最大 + 三类要点去重限 50） */
function mergeReaderFeedback(blocks: StructureBlock[], warnings: string[], input: StructureInput): StructuredResult {
  let source = '';
  const positive: string[] = [];
  const negative: string[] = [];
  const suggestions: string[] = [];
  const insights: string[] = [];

  for (const block of blocks) {
    const s = block.structured;
    if (s.entry_type !== 'reader_feedback') continue;
    const f = s as KnowledgeReaderFeedbackStructured;
    if (infoScore(f.source) > infoScore(source)) source = f.source;
    for (const x of f.positive_points ?? []) positive.push(x);
    for (const x of f.negative_points ?? []) negative.push(x);
    for (const x of f.action_suggestions ?? []) suggestions.push(x);
    for (const x of f.data_insights ?? []) insights.push(x);
  }

  return {
    structured: {
      entry_type: 'reader_feedback',
      source: source || input.title?.trim() || '',
      positive_points: dedupeTrimmed(positive, 50),
      negative_points: dedupeTrimmed(negative, 50),
      action_suggestions: dedupeTrimmed(suggestions, 50),
      ...(insights.length ? { data_insights: dedupeTrimmed(insights, 50) } : {})
    },
    blockCount: blocks.length,
    warnings
  };
}

/** 合并时间线（标题/范围取信息量最大 + 事件按 date_or_order 归一化去重） */
function mergeTimeline(blocks: StructureBlock[], warnings: string[], input: StructureInput): StructuredResult {
  let title = '';
  let scope: 'story_world' | 'creation' | 'other' | '' = '';
  const events: { date_or_order: string; event: string; importance?: 'high' | 'medium' | 'low' }[] = [];
  const seenEvents = new Set<string>();

  for (const block of blocks) {
    const s = block.structured;
    if (s.entry_type !== 'timeline') continue;
    const t = s as KnowledgeTimelineStructured;
    if (infoScore(t.title) > infoScore(title)) title = t.title;
    if (!scope) scope = t.scope;
    for (const e of t.events ?? []) {
      const key = `${normalizeText(e.date_or_order)}|${normalizeText(e.event)}`;
      if (seenEvents.has(key)) continue;
      seenEvents.add(key);
      events.push({ date_or_order: e.date_or_order, event: e.event, ...(e.importance ? { importance: e.importance } : {}) });
    }
  }

  return {
    structured: {
      entry_type: 'timeline',
      title: title || input.title?.trim() || '',
      events,
      scope: scope || 'other'
    },
    blockCount: blocks.length,
    warnings
  };
}

// ───────────────────────────── Mock 实现（确定性） ─────────────────────────────

/**
 * Mock 结构化 Provider：确定性输出，不依赖外部 LLM。
 * 用于打通闭环（录入 → 识别 → 结构化可走通）与 11 类正例单测，结果可编辑确认入库。
 * M3b 接入真实模型时替换为 structure.llm.ts 实现，不改知识库业务逻辑。
 */
@Injectable()
export class MockKnowledgeStructureProvider implements KnowledgeStructureProvider {
  async structure(entry: StructureInput): Promise<StructuredResult> {
    const blocks = chunkText(entry.rawContent, entry);
    for (const block of blocks) {
      block.structured = mockStructureBlock(entry.entryType, block.text.trim(), block.order, entry);
    }
    return mergeStructured(blocks, entry);
  }

  /** 同步版本：供单测直接取结构化结果，避免异步等待 */
  structureSyncForTest(entry: StructureInput): StructuredResult {
    const blocks = chunkText(entry.rawContent, entry);
    for (const block of blocks) {
      block.structured = mockStructureBlock(entry.entryType, block.text.trim(), block.order, entry);
    }
    return mergeStructured(blocks, entry);
  }
}
function mockStructureBlock(
  entryType: KnowledgeEntryType,
  text: string,
  order: number,
  input: StructureInput
): KnowledgeEntryStructured {
  const title = input.title ?? '';
  switch (entryType) {
    case 'article':
    case 'setting':
      return {
        entry_type: entryType,
        paragraphs: [{ order: order + 1, content: text }],
        key_points: mockKeyPoints(text, 0),
        summary: padMin(text, 100, 300),
        tag_list: title ? [clampText(title, 64)] : []
      };
    case 'paper':
      return {
        entry_type: 'paper',
        research_question: clampText(text, 20_000),
        research_method: clampText(text, 20_000),
        core_conclusion: clampText(text, 20_000),
        limitation: clampText(text, 20_000),
        design_insight: clampText(text, 20_000)
      };
    case 'novel':
      return {
        entry_type: 'novel',
        characters: [],
        plot_lines: text ? [{ type: order === 0 ? 'main' : 'branch', summary: clampText(text, 20_000) }] : [],
        narrative_style: [],
        world_setting: title ? clampText(title, 20_000) : ''
      };
    case 'inspiration':
      return { entry_type: 'inspiration', raw_text: text, enriched_text: text, related_ids: [] };
    case 'character':
      return {
        entry_type: 'character',
        name: clampText(title || '角色', 120),
        identity: clampText(title || '身份', 120),
        personality: ['坚韧', '敏锐', '内敛'],
        background: padMin(text || '背景', 100, 400),
        relationships: []
      };
    case 'plot_template':
      return {
        entry_type: 'plot_template',
        structure_name: clampText(title || '情节模板', 120),
        description: clampText(text, 20_000),
        beats: [{ name: clampText(text || `节拍${order + 1}`, 120), order: order + 1, description: clampText(text, 20_000) }]
      };
    case 'reference_work':
      return {
        entry_type: 'reference_work',
        work_title: clampText(title || '对标作品', 120),
        strengths: text ? [clampText(text, 120)] : [],
        weaknesses: [],
        key_techniques: [],
        takeaways: []
      };
    case 'technique':
      return {
        entry_type: 'technique',
        technique_name: clampText(title || '技法', 120),
        description: clampText(text, 20_000),
        steps: text ? [clampText(text, 20_000)] : [],
        examples: [],
        common_mistakes: []
      };
    case 'reader_feedback':
      return {
        entry_type: 'reader_feedback',
        source: clampText(title || '读者反馈', 120),
        positive_points: text ? [clampText(text, 20_000)] : [],
        negative_points: [],
        action_suggestions: []
      };
    case 'timeline':
      return {
        entry_type: 'timeline',
        title: clampText(title || '时间线', 120),
        events: text
          ? [{ date_or_order: `第${order + 1}段`, event: clampText(text, 20_000), importance: 'medium' }]
          : [],
        scope: 'creation'
      };
  }
}

/**
 * 生成确定性核心观点（供 Mock 分支使用）：
 * 以段落文本截断为基准，不足 3 条时补派生要点，满足 article/setting
 * key_points.min(3) 契约（06-设计更新 §3.2 数量口径）。
 */
function mockKeyPoints(text: string, _order: number): string[] {
  const kp = dedupeTrimmed([clampText(text.trim() || '核心观点', 120)], 8);
  while (kp.length < 3) kp.push(`要点${kp.length + 1}`);
  return kp.slice(0, 8);
}