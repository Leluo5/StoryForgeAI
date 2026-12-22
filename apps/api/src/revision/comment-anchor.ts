import type { AnchorStatus, CommentAnchor } from '@storyforge/contracts';
import { parseDocument } from '@storyforge/editor-schema';

// P1-12 评论锚点自动 orphan：纯定位逻辑（无数据库依赖，便于单测）。
//
// 坐标系：评论锚点存的是 ProseMirror 文档位置（前端 captureAnchor 用 state.selection.from/to），
// 而 original_text 是选区纯文本。此前 comment.service.ts 里的 relocateAnchor 直接把纯文本字符
// 下标写回 start/end，坐标系不一致会把锚点写错（见 docs/01-产品与设计/工作台壳层-卷UI4-批注与锚定探讨.md §11）。
// 这里改为：按 textBetween(0, docSize, '\n', '\n') 的口径重建「纯文本 + 每个字符的文档位置」索引，
// 命中原文后把命中区间映射回文档位置，保证写回的 start/end 与前端同坐标。

export type AnchorOrphanReason = 'quote_missing' | 'empty_quote' | 'invalid_anchor';

export interface AnchorResolution {
  anchor: CommentAnchor;
  anchor_status: AnchorStatus;
  orphaned_reason: AnchorOrphanReason | null;
}

export interface DocumentTextIndex {
  /** 与 ProseMirror textBetween(0, size, '\n', '\n') 对齐的纯文本 */
  text: string;
  /** positions[i] 为 text[i] 的文档位置；块/叶子分隔符为 -1 */
  positions: number[];
  /** 文档内容大小（ProseMirror doc.content.size） */
  size: number;
}

/** 重建纯文本索引：块之间与叶子节点按 textBetween 口径插入换行分隔符 */
export function buildDocumentTextIndex(document: unknown): DocumentTextIndex {
  const doc = parseDocument(document);
  let text = '';
  const positions: number[] = [];
  let separated = true;
  doc.descendants((node, pos) => {
    if (node.isText) {
      const value = node.text ?? '';
      for (let offset = 0; offset < value.length; offset += 1) {
        text += value[offset];
        positions.push(pos + offset);
      }
      separated = false;
      return;
    }
    if (node.isLeaf) {
      text += '\n';
      positions.push(-1);
      separated = false;
      return;
    }
    if (!separated && node.isBlock) {
      text += '\n';
      positions.push(-1);
      separated = true;
    }
  });
  return { text, positions, size: doc.content.size };
}

/** 命中区间 → 文档位置：起点取首个真实字符，终点取末个真实字符 + 1 */
function toDocumentRange(index: DocumentTextIndex, start: number, length: number): { start: number; end: number } | null {
  let from = -1;
  let to = -1;
  for (let cursor = start; cursor < start + length; cursor += 1) {
    const position = index.positions[cursor];
    if (position === undefined || position < 0) continue;
    if (from < 0) from = position;
    to = position + 1;
  }
  if (from < 0 || to <= from) return null;
  return { start: from, end: to };
}

/** 用前后文给候选命中打分（原文扁平但多次出现时择优） */
function contextScore(index: DocumentTextIndex, at: number, anchor: CommentAnchor): number {
  let score = 0;
  if (anchor.before_text && index.text.slice(0, at).endsWith(anchor.before_text)) score += 2;
  if (anchor.after_text && index.text.slice(at + anchor.original_text.length).startsWith(anchor.after_text)) score += 2;
  // 相同上下文时优先靠近旧偏移的命中，避免跨段重复句被搬到文首
  score -= Math.abs(at - anchor.start) / 1_000_000;
  return score;
}

/**
 * 把锚点重定位到新文档：
 * - 原文仍在 → attached（偏移变化则迁移并保留评论）
 * - 原文缺失 → orphaned（保留 anchor 原文引用，供面板展示）
 * - 空原文 → 位置仍在文档范围内则保留 attached，否则 orphaned(empty_quote)
 */
export function resolveCommentAnchor(anchor: CommentAnchor, document: unknown, chapterVersion: number): AnchorResolution {
  const index = buildDocumentTextIndex(document);
  const original = anchor.original_text;
  if (!original) {
    const inRange = anchor.start >= 0 && anchor.end > anchor.start && anchor.end <= index.size + 1;
    if (inRange) {
      return { anchor: { ...anchor, version: chapterVersion }, anchor_status: 'attached', orphaned_reason: null };
    }
    return { anchor: { ...anchor }, anchor_status: 'orphaned', orphaned_reason: 'empty_quote' };
  }

  const candidates: number[] = [];
  let at = index.text.indexOf(original);
  while (at >= 0) {
    candidates.push(at);
    at = index.text.indexOf(original, at + 1);
  }
  if (candidates.length === 0) {
    return { anchor: { ...anchor }, anchor_status: 'orphaned', orphaned_reason: 'quote_missing' };
  }

  let best = candidates[0]!;
  let bestScore = contextScore(index, best, anchor);
  for (const candidate of candidates.slice(1)) {
    const score = contextScore(index, candidate, anchor);
    if (score > bestScore) {
      best = candidate;
      bestScore = score;
    }
  }

  const range = toDocumentRange(index, best, original.length);
  if (!range) {
    return { anchor: { ...anchor }, anchor_status: 'orphaned', orphaned_reason: 'quote_missing' };
  }
  return {
    anchor: { ...anchor, start: range.start, end: range.end, version: chapterVersion },
    anchor_status: 'attached',
    orphaned_reason: null
  };
}
