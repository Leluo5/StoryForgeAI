// W18 T01 合并建议相似度纯函数（知识库强化设计-P1P2 §2.1 / §2.2）
// 依据：docs/01-产品与设计/知识库强化设计-P1P2.md §2.1「近似去重：按标题归一 + 摘要相似度（≥0.85）」。
//
// 边界：只算候选对，不查库、不写库；只建议不自动合并。
// 规则：
//   - 仅同一条目类型内比较（article 与 inspiration 不复用同一份结构，跨类型合并无意义）；
//   - 标题归一后完全相同 → 1 分；否则标题/摘要各算字符二元组 Dice 相似度，取较大值；
//   - 达到阈值才成为候选；保留较早条目为 target，较新条目为 source（稳定排序：created_at, id）。

import { KNOWLEDGE_MERGE_THRESHOLD } from '@storyforge/contracts';

export interface MergeEntryInput {
  id: string;
  title: string;
  entry_type: string;
  structured: unknown;
  original_text: string;
  created_at: Date;
}

export interface MergeCandidate {
  source_entry_id: string;
  target_entry_id: string;
  score: number;
}

export interface MergeCandidateOptions {
  threshold?: number;
  max_suggestions?: number;
}

const DEFAULT_MAX_SUGGESTIONS = 200;

type Structured = Record<string, unknown>;

function record(value: unknown): Structured {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  return value as Structured;
}

function text(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

/** 标题归一：NFKC、小写、去空白/标点/符号（《》、「」等一并去掉） */
export function normalizeMergeTitle(raw: string): string {
  return raw.normalize('NFKC').toLowerCase().replace(/[\s\p{P}\p{S}]/gu, '');
}

function bigramCounts(value: string): Map<string, number> {
  const counts = new Map<string, number>();
  for (let i = 0; i < value.length - 1; i++) {
    const gram = value.slice(i, i + 2);
    counts.set(gram, (counts.get(gram) ?? 0) + 1);
  }
  return counts;
}

/** 字符二元组 Dice 相似度（0–1）；任一侧过短或为空返回 0，归一后完全相同返回 1 */
export function textSimilarity(a: string, b: string): number {
  const left = normalizeMergeTitle(a);
  const right = normalizeMergeTitle(b);
  if (!left || !right) return 0;
  if (left === right) return 1;
  if (left.length < 2 || right.length < 2) return 0;

  const leftCounts = bigramCounts(left);
  const rightCounts = bigramCounts(right);
  let overlap = 0;
  for (const [gram, count] of leftCounts) {
    const other = rightCounts.get(gram);
    if (other) overlap += Math.min(count, other);
  }
  return (2 * overlap) / (left.length - 1 + right.length - 1);
}

// 摘要候选字段：优先结构化摘要，缺失时回退原文（与列表摘要素材一致）
const SUMMARY_FIELDS = [
  'summary',
  'plot_summary',
  'core_conclusion',
  'research_question',
  'background',
  'world_setting',
  'raw_text',
  'description'
] as const;

/** 条目比较文本：结构化摘要字段拼接，缺失时取原文 */
export function mergeComparableText(entry: MergeEntryInput): string {
  const structured = record(entry.structured);
  const parts: string[] = [];
  for (const field of SUMMARY_FIELDS) {
    const value = text(structured[field]).trim();
    if (value) parts.push(value);
  }
  return parts.length > 0 ? parts.join(' ') : entry.original_text;
}

function compareOrder(a: MergeEntryInput, b: MergeEntryInput): number {
  const diff = a.created_at.getTime() - b.created_at.getTime();
  if (diff !== 0) return diff;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

/**
 * 生成合并候选（只建议）：
 * 同类型两两比较，score = max(标题相似度, 摘要相似度)，≥ 阈值才输出；
 * 输出按 score 降序，超出上限截断。
 */
export function buildMergeSuggestions(
  entries: MergeEntryInput[],
  options: MergeCandidateOptions = {}
): MergeCandidate[] {
  const threshold = options.threshold ?? KNOWLEDGE_MERGE_THRESHOLD;
  const maxSuggestions = options.max_suggestions ?? DEFAULT_MAX_SUGGESTIONS;

  // 去重（同一 id 只保留首条）并按类型分组
  const unique = new Map<string, MergeEntryInput>();
  for (const entry of entries) {
    if (!entry.id || !entry.title) continue;
    if (!unique.has(entry.id)) unique.set(entry.id, entry);
  }
  const groups = new Map<string, MergeEntryInput[]>();
  for (const entry of unique.values()) {
    const group = groups.get(entry.entry_type) ?? [];
    group.push(entry);
    groups.set(entry.entry_type, group);
  }

  const candidates: MergeCandidate[] = [];
  for (const group of groups.values()) {
    const ordered = [...group].sort(compareOrder);
    for (let i = 0; i < ordered.length; i++) {
      for (let j = i + 1; j < ordered.length; j++) {
        const older = ordered[i]!;
        const newer = ordered[j]!;
        const score = Math.max(
          textSimilarity(older.title, newer.title),
          textSimilarity(mergeComparableText(older), mergeComparableText(newer))
        );
        if (score < threshold) continue;
        candidates.push({
          source_entry_id: newer.id,
          target_entry_id: older.id,
          score: Number(score.toFixed(4))
        });
      }
    }
  }

  return candidates
    .sort((a, b) => b.score - a.score || (a.source_entry_id < b.source_entry_id ? -1 : 1))
    .slice(0, maxSuggestions);
}
