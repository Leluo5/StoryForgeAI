// W18 T03 旧 structured → v1.1 结构化转换（知识库强化设计-P1P2 §2.1 / §2.3）
// 依据：契约 knowledge.ts 的 4 类旧口径（article / paper / novel / inspiration）与新 11 类受控结构。
//
// 边界：纯函数，不查库不写库；输入旧结构化 JSON，输出新结构或失败原因。
// 口径：
//   - 已符合新结构 → skipped（不重复迁移）；
//   - 可转换 → migrated（由服务层写回 structured 并重算 search_text）；
//   - 结构不可识别 / 必填字段缺失 → failed（服务层只标记 structure_status=failed，
//     保留原结构化不动，前端回退原文展示）。
import {
  articleStructuredSchema,
  inspirationStructuredSchema,
  novelStructuredSchema,
  paperStructuredSchema,
  type KnowledgeStructuredMigrationType
} from '@storyforge/contracts';

type Structured = Record<string, unknown>;

const SUPPORTED_TYPES: readonly KnowledgeStructuredMigrationType[] = [
  'article',
  'paper',
  'novel',
  'inspiration'
];

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export interface LegacyConversionResult {
  status: 'migrated' | 'skipped' | 'failed';
  structured?: Structured;
  reason?: string;
}

function record(value: unknown): Structured {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  return value as Structured;
}

function text(value: unknown): string {
  return typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : '';
}

function list(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function strings(value: unknown, maxLength = 20_000): string[] {
  return list(value)
    .map((item) => text(item).slice(0, maxLength))
    .filter((item) => item.length > 0);
}

function firstText(...values: unknown[]): string {
  for (const value of values) {
    const result = text(value);
    if (result) return result;
  }
  return '';
}

// 摘要：旧摘要 + 段落拼接，不足 100 字补原文（契约 summary 100–300），超长截断
function buildSummary(legacySummary: string, paragraphs: string[], originalText: string): string {
  let summary = [legacySummary, ...paragraphs].filter(Boolean).join(' ').trim();
  if (summary.length < 100) summary = `${summary} ${originalText.replace(/\s+/g, ' ').trim()}`.trim();
  if (summary.length > 300) summary = `${summary.slice(0, 299)}…`;
  return summary;
}

function convertArticle(raw: Structured, originalText: string): Structured {
  const sectionRows = list(raw.sections).map(record);
  const paragraphValues = list(raw.paragraphs);
  const paragraphs: Structured[] = [];

  if (paragraphValues.some((item) => typeof item === 'string')) {
    strings(raw.paragraphs).forEach((content, index) => {
      paragraphs.push({ order: index + 1, content: content.slice(0, 20_000) });
    });
  } else if (paragraphValues.length > 0) {
    paragraphValues.forEach((item, index) => {
      const row = record(item);
      const content = text(row.content);
      if (!content) return;
      const order = typeof row.order === 'number' && row.order > 0 ? Math.trunc(row.order) : index + 1;
      const summary = text(row.summary);
      paragraphs.push({
        order,
        content: content.slice(0, 20_000),
        ...(summary ? { summary: summary.slice(0, 20_000) } : {})
      });
    });
  }

  if (paragraphs.length === 0) {
    sectionRows.forEach((row, index) => {
      const content = text(row.content);
      if (!content) return;
      paragraphs.push({ order: index + 1, content: content.slice(0, 20_000) });
    });
  }
  paragraphs.splice(100);

  // 核心观点：优先旧 key_points，不足 3 条时用段落小标题补齐
  const keyPoints = strings(raw.key_points, 200).slice(0, 8);
  if (keyPoints.length < 3) {
    for (const row of sectionRows) {
      const heading = text(row.heading).slice(0, 200);
      if (heading && !keyPoints.includes(heading)) keyPoints.push(heading);
      if (keyPoints.length >= 8) break;
    }
  }

  const summary = buildSummary(text(raw.summary), paragraphs.map((row) => text(row.content)), originalText);
  return {
    paragraphs,
    key_points: keyPoints,
    summary,
    tag_list: strings(raw.tag_list, 40).slice(0, 20)
  };
}

function convertPaper(raw: Structured): Structured {
  return {
    research_question: firstText(raw.research_question, raw.question, raw.research_topic).slice(0, 20_000),
    research_method: firstText(raw.research_method, raw.method).slice(0, 20_000),
    core_conclusion: firstText(raw.core_conclusion, raw.findings, raw.conclusion).slice(0, 20_000),
    limitation: firstText(raw.limitation, raw.limitations, raw.limit).slice(0, 20_000),
    design_insight: firstText(raw.design_insight, raw.inspiration, raw.design_inspiration).slice(0, 20_000)
  };
}

function convertNovel(raw: Structured): Structured {
  const characters: Structured[] = [];
  for (const item of list(raw.characters).slice(0, 200)) {
    if (typeof item === 'string') {
      const name = text(item).slice(0, 200);
      if (name) characters.push({ name, description: '' });
      continue;
    }
    const row = record(item);
    const name = text(row.name).slice(0, 200);
    if (!name) continue;
    const relationships = strings(row.relationships, 200).slice(0, 100);
    characters.push({
      name,
      description: text(row.description).slice(0, 20_000),
      ...(relationships.length > 0 ? { relationships } : {})
    });
  }

  const plotLines: Structured[] = [];
  for (const item of list(raw.plot_lines).slice(0, 100)) {
    if (typeof item === 'string') {
      const summary = text(item).slice(0, 20_000);
      if (summary) plotLines.push({ type: 'main', summary });
      continue;
    }
    const row = record(item);
    const summary = text(row.summary).slice(0, 20_000);
    if (!summary) continue;
    const type = row.type === 'branch' || row.type === 'hidden' ? row.type : 'main';
    const keyEvents = strings(row.key_events, 20_000).slice(0, 50);
    plotLines.push({
      type,
      summary,
      ...(keyEvents.length > 0 ? { key_events: keyEvents } : {})
    });
  }

  return {
    characters,
    plot_lines: plotLines,
    narrative_style: strings(raw.narrative_style, 200).slice(0, 50),
    world_setting: text(raw.world_setting).slice(0, 20_000)
  };
}

function convertInspiration(raw: Structured, originalText: string): Structured {
  return {
    raw_text: firstText(raw.raw_text) ? text(raw.raw_text).slice(0, 20_000) : originalText.slice(0, 20_000),
    enriched_text: firstText(raw.enriched_text, raw.completion).slice(0, 20_000),
    related_ids: list(raw.related_ids)
      .map((item) => text(item))
      .filter((item) => UUID_PATTERN.test(item))
      .slice(0, 3)
  };
}

const CONVERTERS: Record<
  KnowledgeStructuredMigrationType,
  (raw: Structured, originalText: string) => Structured
> = {
  article: convertArticle,
  paper: (raw) => convertPaper(raw),
  novel: (raw) => convertNovel(raw),
  inspiration: convertInspiration
};

const SCHEMAS = {
  article: articleStructuredSchema,
  paper: paperStructuredSchema,
  novel: novelStructuredSchema,
  inspiration: inspirationStructuredSchema
} as const;

function isSupportedType(value: string): value is KnowledgeStructuredMigrationType {
  return (SUPPORTED_TYPES as readonly string[]).includes(value);
}

function describeIssues(result: { success: false; error: { issues: Array<{ path: Array<string | number>; message: string }> } }): string {
  const issue = result.error.issues[0];
  if (!issue) return '结构校验失败';
  const path = issue.path.length > 0 ? `${issue.path.join('.')}: ` : '';
  return `${path}${issue.message}`.slice(0, 200);
}

/**
 * 把旧结构化转换为 v1.1 结构。
 * - 非 4 类 / 无结构 / 已符合新结构 → skipped；
 * - 可转换 → migrated（structured 为新结构）；
 * - 转换后仍不合法 → failed（reason 为首个校验问题，服务层保留原结构并回退原文）。
 */
export function convertLegacyStructured(input: {
  entry_type: string;
  structured: unknown;
  original_text: string;
}): LegacyConversionResult {
  if (!isSupportedType(input.entry_type)) {
    return { status: 'skipped', reason: 'unsupported_type' };
  }
  const raw = record(input.structured);
  if (Object.keys(raw).length === 0) {
    return { status: 'skipped', reason: 'empty_structured' };
  }

  const type = input.entry_type;
  const schema = SCHEMAS[type];
  if (schema.safeParse(raw).success) {
    return { status: 'skipped', reason: 'already_current' };
  }

  const converted = CONVERTERS[type](raw, input.original_text);
  const parsed = schema.safeParse(converted);
  if (!parsed.success) {
    return { status: 'failed', reason: describeIssues(parsed) };
  }
  return { status: 'migrated', structured: parsed.data as unknown as Structured };
}
