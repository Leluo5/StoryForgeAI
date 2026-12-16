import type { PlotDraftNode, PlotGenerationDiffItem } from '@storyforge/contracts';
import { PLOT_DIFF_SIMILARITY_THRESHOLD } from '@storyforge/contracts';

// W17 T04 差异解析与节点匹配（剧情强化设计 §3.1）
// 纯函数：输入重新解析的草稿节点与既有树节点，输出「新增 / 修改 / 待删」三类差异。
// 身份匹配顺序：标题完全相同 → 来源章节相同且文本相似度 ≥0.75 → 文本相似度 ≥0.75；
// 命中即视为同一节点。待删只统计锚定在本次区间章节内的节点，无锚点节点不进入待删
// （避免把手工节点误判为待删），修改/删除最终仍需作者逐条勾选。

export interface PlotDiffExistingNode {
  id: string;
  title: string;
  summary: string | null;
  content: string;
  sibling_order: number;
}

export interface ComputePlotGenerationDiffInput {
  nodes: PlotDraftNode[];
  existing: PlotDiffExistingNode[];
  // 节点 id → 锚点所在章节集合（来源章节口径）
  nodeChapters: Map<string, ReadonlySet<string>>;
  rangeChapterIds: ReadonlySet<string>;
}

export interface PlotGenerationDiffResult {
  added: PlotGenerationDiffItem[];
  modified: PlotGenerationDiffItem[];
  removed: PlotGenerationDiffItem[];
}

type ChangedField = PlotGenerationDiffItem['changed_fields'][number];

const NON_WORD = /[^\p{L}\p{N}]+/gu;

/** 归一化：去大小写、空白与标点，只保留字母数字（中英混排一视同仁） */
export function normalizeForMatch(value: string): string {
  return value.toLowerCase().replace(NON_WORD, '');
}

function bigrams(value: string): Map<string, number> {
  const map = new Map<string, number>();
  if (!value) return map;
  if (value.length === 1) {
    map.set(value, 1);
    return map;
  }
  for (let index = 0; index < value.length - 1; index += 1) {
    const gram = value.slice(index, index + 2);
    map.set(gram, (map.get(gram) ?? 0) + 1);
  }
  return map;
}

/** 字符二元组 Dice 系数：0（完全不同）– 1（完全相同），对中文短标题比编辑距离更稳 */
export function bigramDice(a: string, b: string): number {
  if (!a || !b) return 0;
  const left = bigrams(a);
  const right = bigrams(b);
  let total = 0;
  let intersection = 0;
  for (const count of left.values()) total += count;
  for (const count of right.values()) total += count;
  for (const [gram, count] of left) {
    const other = right.get(gram);
    if (other) intersection += Math.min(count, other);
  }
  return total === 0 ? 0 : (2 * intersection) / total;
}

function round3(value: number): number {
  return Math.round(value * 1000) / 1000;
}

/**
 * 相似度：标题占 40%、概要+正文占 60%。
 * 正文权重更高：标题常被重写，但同一剧情节点的正文往往高度重合；
 * 标题单独相同的情况已由「标题完全相同」规则先行命中。
 */
export function scoreNodeSimilarity(
  draft: Pick<PlotDraftNode, 'title' | 'summary' | 'content'>,
  existing: PlotDiffExistingNode
): number {
  const titleScore = bigramDice(normalizeForMatch(draft.title), normalizeForMatch(existing.title));
  const bodyScore = bigramDice(
    normalizeForMatch(`${draft.summary ?? ''}${draft.content ?? ''}`),
    normalizeForMatch(`${existing.summary ?? ''}${existing.content}`)
  );
  return round3(titleScore * 0.4 + bodyScore * 0.6);
}

function changedFields(
  draft: { title: string; summary: string | null; content: string },
  existing: PlotDiffExistingNode
): ChangedField[] {
  const fields: ChangedField[] = [];
  if (draft.title.trim() !== existing.title.trim()) fields.push('title');
  if (draft.summary !== (existing.summary ?? null)) fields.push('summary');
  if (draft.content !== existing.content) fields.push('content');
  return fields;
}

interface MatchCandidate {
  node: PlotDiffExistingNode;
  reason: 'title' | 'chapter' | 'similarity';
  score: number;
}

/** 同分时按兄弟序、再按 id 取稳定结果，保证差异计算可复现 */
function pickBest(
  candidates: PlotDiffExistingNode[],
  draft: Pick<PlotDraftNode, 'title' | 'summary' | 'content'>
): { node: PlotDiffExistingNode; score: number } | null {
  let best: { node: PlotDiffExistingNode; score: number } | null = null;
  for (const node of candidates) {
    const score = scoreNodeSimilarity(draft, node);
    if (
      !best ||
      score > best.score ||
      (score === best.score &&
        (node.sibling_order < best.node.sibling_order ||
          (node.sibling_order === best.node.sibling_order && node.id < best.node.id)))
    ) {
      best = { node, score };
    }
  }
  return best;
}

function findMatch(
  draft: Pick<PlotDraftNode, 'title' | 'summary' | 'content'>,
  existing: PlotDiffExistingNode[],
  claimed: Set<string>,
  inRange: (nodeId: string) => boolean
): MatchCandidate | null {
  const available = existing.filter((node) => !claimed.has(node.id));

  // ① 标题完全相同：跨章节的稳定身份，命中即同一节点
  const normalizedTitle = normalizeForMatch(draft.title);
  const sameTitle = available.filter((node) => normalizeForMatch(node.title) === normalizedTitle);
  if (sameTitle.length > 0) {
    const best = pickBest(sameTitle, draft)!;
    return { node: best.node, reason: 'title', score: 1 };
  }

  // ② 来源章节相同：只看锚定在本次区间的节点，相似度达阈值才算命中
  const sameChapter = available.filter((node) => inRange(node.id));
  if (sameChapter.length > 0) {
    const best = pickBest(sameChapter, draft)!;
    if (best.score >= PLOT_DIFF_SIMILARITY_THRESHOLD) {
      return { node: best.node, reason: 'chapter', score: best.score };
    }
  }

  // ③ 全局文本相似度兜底（无锚点或跨章节点）
  if (available.length > 0) {
    const best = pickBest(available, draft)!;
    if (best.score >= PLOT_DIFF_SIMILARITY_THRESHOLD) {
      return { node: best.node, reason: 'similarity', score: best.score };
    }
  }
  return null;
}

export function computeGenerationDiff(input: ComputePlotGenerationDiffInput): PlotGenerationDiffResult {
  const existing = [...input.existing].sort(
    (a, b) => a.sibling_order - b.sibling_order || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
  );
  const inRange = (nodeId: string): boolean => {
    const chapters = input.nodeChapters.get(nodeId);
    if (!chapters) return false;
    for (const chapterId of chapters) {
      if (input.rangeChapterIds.has(chapterId)) return true;
    }
    return false;
  };

  const added: PlotGenerationDiffItem[] = [];
  const modified: PlotGenerationDiffItem[] = [];
  const removed: PlotGenerationDiffItem[] = [];
  const claimed = new Set<string>();
  // 草稿下标 → 差异项 id / 命中的既有节点 id，用于还原父子挂载点
  const itemIdByIndex = new Map<number, string>();
  const nodeIdByIndex = new Map<number, string>();

  for (const [index, draft] of input.nodes.entries()) {
    const summary = draft.summary && draft.summary.trim() ? draft.summary.trim() : null;
    const content = draft.content ?? '';
    const match = findMatch({ title: draft.title, summary, content }, existing, claimed, inRange);
    const parentIndex = draft.parent_index ?? null;
    const parentItemId = parentIndex === null ? null : itemIdByIndex.get(parentIndex) ?? null;
    const parentNodeId =
      parentIndex === null || parentItemId ? null : nodeIdByIndex.get(parentIndex) ?? null;

    if (!match) {
      const itemId = `add-${index}`;
      added.push({
        id: itemId,
        change_type: 'added',
        title: draft.title.trim(),
        summary,
        content,
        parent_item_id: parentItemId,
        parent_node_id: parentNodeId,
        matched_node_id: null,
        matched_title: null,
        match_reason: null,
        match_score: null,
        changed_fields: []
      });
      itemIdByIndex.set(index, itemId);
      continue;
    }

    claimed.add(match.node.id);
    nodeIdByIndex.set(index, match.node.id);
    const fields = changedFields({ title: draft.title, summary, content }, match.node);
    // 结构上命中但内容一致：不算差异，未命中任何差异项
    if (fields.length === 0) continue;
    const itemId = `mod-${match.node.id}`;
    modified.push({
      id: itemId,
      change_type: 'modified',
      title: draft.title.trim(),
      summary,
      content,
      parent_item_id: parentItemId,
      parent_node_id: parentNodeId,
      matched_node_id: match.node.id,
      matched_title: match.node.title,
      match_reason: match.reason,
      match_score: match.score,
      changed_fields: fields
    });
    itemIdByIndex.set(index, itemId);
  }

  for (const node of existing) {
    if (claimed.has(node.id) || !inRange(node.id)) continue;
    removed.push({
      id: `del-${node.id}`,
      change_type: 'removed',
      title: node.title,
      summary: node.summary,
      content: node.content,
      parent_item_id: null,
      parent_node_id: null,
      matched_node_id: node.id,
      matched_title: node.title,
      match_reason: null,
      match_score: null,
      changed_fields: []
    });
  }

  return { added, modified, removed };
}
