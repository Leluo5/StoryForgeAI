// W18 T04 列表可扫读纯函数（知识库强化设计-P1P2 §三）
// 依据：docs/01-产品与设计/知识库强化设计-P1P2.md §3.1–§3.4、知识库展示优化方案 §3.2。
//
// 边界：本文件只做「结构化数据 → 预览行 / 状态簇」的纯计算，不查库、不写库；
// 服务端一次算好，前端只渲染（单一计算源）。11 类条目各有专属预览行，
// 字段缺失或旧结构化结构一律降级为空行，最终回退原文首句。

import type {
  KnowledgeEntryFlag,
  KnowledgeEntryPreview,
  KnowledgeEntryType
} from '@storyforge/contracts';
import {
  KNOWLEDGE_PREVIEW_LINE_LENGTH_MAX,
  KNOWLEDGE_PREVIEW_LINE_MAX,
  KNOWLEDGE_STALE_DAYS
} from '@storyforge/contracts';

// 预览行长度：契约上限 120；原文兜底更短（列表一行可读）
const LINE_MAX = KNOWLEDGE_PREVIEW_LINE_LENGTH_MAX;
const RAW_FALLBACK_MAX = 80;
const QUESTION_MAX = 40;

type Structured = Record<string, unknown>;

function record(value: unknown): Structured {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  return value as Structured;
}

function rows(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function text(value: unknown): string {
  if (typeof value !== 'string') return '';
  return value.replace(/\s+/g, ' ').trim();
}

function clip(value: string, max = LINE_MAX): string {
  if (value.length <= max) return value;
  return `${value.slice(0, max - 1)}…`;
}

function pushLine(lines: string[], value: unknown, max = LINE_MAX): void {
  const line = clip(text(value), max);
  if (!line || lines.includes(line)) return;
  if (lines.length >= KNOWLEDGE_PREVIEW_LINE_MAX) return;
  lines.push(line);
}

function countOf(value: unknown): number {
  return rows(value).length;
}

/** 原文首句（去换行、截断），作为所有类型的最终兜底 */
function rawFallback(rawText: string): string {
  const flat = rawText.replace(/\s+/g, ' ').trim();
  return clip(flat, RAW_FALLBACK_MAX);
}

// 旧一代结构化结构（sections / plot_summary / completion 等）兜底，
// 与 entries.service 的 search_text 摘要提取保持同一口径。
function legacyLines(structured: Structured, lines: string[]): void {
  for (const section of rows(structured.sections)) {
    const item = record(section);
    pushLine(lines, item.heading);
    pushLine(lines, item.content);
  }
  pushLine(lines, structured.summary);
  pushLine(lines, structured.plot_summary);
  pushLine(lines, structured.completion);
  pushLine(lines, structured.findings);
}

function articleLines(structured: Structured, lines: string[]): void {
  pushLine(lines, structured.summary);
  for (const point of rows(structured.key_points)) pushLine(lines, point);
  for (const paragraph of rows(structured.paragraphs)) pushLine(lines, record(paragraph).content);
}

/** 11 类专属预览行（展示优化方案 §3.2） */
export function buildEntryPreview(input: {
  entry_type: string;
  structured: unknown;
  original_text: string;
  has_outline?: boolean;
}): KnowledgeEntryPreview {
  const type = input.entry_type as KnowledgeEntryType;
  const structured = record(input.structured);
  const lines: string[] = [];
  let badge: string | undefined;

  switch (type) {
    case 'article':
      articleLines(structured, lines);
      break;
    case 'setting': {
      for (const item of rows(structured.setting_items)) {
        const setting = record(item);
        pushLine(lines, setting.name);
        pushLine(lines, setting.content);
      }
      articleLines(structured, lines);
      break;
    }
    case 'paper':
      pushLine(lines, structured.research_question, QUESTION_MAX);
      pushLine(lines, structured.core_conclusion);
      pushLine(lines, structured.design_insight);
      break;
    case 'novel': {
      const characters = countOf(structured.characters);
      const plotLines = countOf(structured.plot_lines);
      if (characters > 0 || plotLines > 0) pushLine(lines, `角色 ${characters} · 情节节点 ${plotLines}`);
      for (const style of rows(structured.narrative_style)) pushLine(lines, style);
      pushLine(lines, structured.world_setting);
      if (input.has_outline) badge = '大纲';
      break;
    }
    case 'inspiration':
      pushLine(lines, structured.raw_text);
      pushLine(lines, structured.enriched_text);
      break;
    case 'character': {
      const identity = text(structured.identity);
      const personality = rows(structured.personality).map(text).filter(Boolean);
      if (identity && personality.length > 0) pushLine(lines, `${identity} · ${personality.join('、')}`);
      else pushLine(lines, identity || personality.join('、'));
      pushLine(lines, structured.background);
      break;
    }
    case 'plot_template': {
      pushLine(lines, structured.structure_name);
      const beats = countOf(structured.beats);
      if (beats > 0) pushLine(lines, `${beats} 拍`);
      pushLine(lines, structured.description);
      break;
    }
    case 'reference_work': {
      pushLine(lines, structured.work_title);
      const takeaways = countOf(structured.takeaways);
      if (takeaways > 0) pushLine(lines, `拆解要点 ${takeaways}`);
      for (const technique of rows(structured.key_techniques)) pushLine(lines, technique);
      break;
    }
    case 'technique': {
      pushLine(lines, structured.technique_name);
      for (const scene of rows(structured.applicable_scenes)) pushLine(lines, scene);
      pushLine(lines, structured.description);
      break;
    }
    case 'reader_feedback': {
      pushLine(lines, structured.source);
      const positive = countOf(structured.positive_points);
      const negative = countOf(structured.negative_points);
      if (positive > 0 || negative > 0) pushLine(lines, `好评 ${positive} · 差评 ${negative}`);
      for (const point of rows(structured.positive_points)) pushLine(lines, point);
      break;
    }
    case 'timeline': {
      const events = rows(structured.events).map(record);
      if (events.length > 0) {
        const first = text(events[0]?.date_or_order);
        const last = text(events[events.length - 1]?.date_or_order);
        pushLine(lines, first && last && first !== last ? `${first} – ${last}` : first || last);
        pushLine(lines, `${events.length} 个事件`);
        pushLine(lines, events[0]?.event);
      }
      break;
    }
    default:
      break;
  }

  if (lines.length === 0) legacyLines(structured, lines);
  if (lines.length === 0) pushLine(lines, rawFallback(input.original_text), RAW_FALLBACK_MAX);

  return {
    type,
    lines,
    ...(badge !== undefined ? { badge } : {})
  };
}

/**
 * 状态簇（知识库强化设计-P1P2 §3.1）：
 * - has_refs：被作品引用；
 * - stale：90 天未更新、无引用、无标签 → 待整理（只标注不删除）；
 * - needs_review：结构化/大纲处理失败，需人工确认；
 * - private：作品私有（T06 可见性落地后由服务层传入 visibility）。
 * 顺序固定，前端按序渲染最多 3 个。
 */
export function buildEntryFlags(input: {
  ref_work_count?: number;
  tag_count: number;
  updated_at: Date | string;
  structure_status: string;
  outline_status?: string | null;
  visibility?: 'global' | 'work';
  now?: Date;
}): KnowledgeEntryFlag[] {
  const flags: KnowledgeEntryFlag[] = [];
  const refCount = input.ref_work_count ?? 0;
  if (refCount > 0) flags.push('has_refs');

  const updatedAt = input.updated_at instanceof Date ? input.updated_at : new Date(input.updated_at);
  const now = input.now ?? new Date();
  const ageDays = (now.getTime() - updatedAt.getTime()) / (24 * 60 * 60 * 1000);
  if (refCount === 0 && input.tag_count === 0 && Number.isFinite(ageDays) && ageDays >= KNOWLEDGE_STALE_DAYS) {
    flags.push('stale');
  }

  if (input.visibility === 'work') flags.push('private');

  if (input.structure_status === 'failed' || input.outline_status === 'failed') {
    flags.push('needs_review');
  }

  return flags;
}
