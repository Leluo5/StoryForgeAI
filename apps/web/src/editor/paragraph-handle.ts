import type { Node } from 'prosemirror-model';
import type { Transaction } from 'prosemirror-state';

// W22 段落把手（M3c-14 粒度扩展补齐）：
// 段落把手复用统一粒度注册表（paragraph 组：润色/扩写/改写/加待办）并支持拖动重排顶层文本块。
// 本文件只放纯函数，便于在不依赖 DOM 布局的环境下单测。

export interface TextBlockRange {
  /** 顶层块索引（doc.child(index)） */
  index: number;
  /** 块内容起止（用于选区快照） */
  from: number;
  to: number;
  /** 块节点边界（from - 1 与 to + 1 口径，供事务使用） */
  blockStart: number;
  blockEnd: number;
  /** 块内纯文本 */
  text: string;
}

/** 顶层块起点：按前序节点 nodeSize 累加 */
export function topLevelBlockStart(doc: Node, index: number): number {
  let start = 0;
  for (let i = 0; i < index; i += 1) start += doc.child(i).nodeSize;
  return start;
}

/**
 * 光标位置所在的顶层文本块（段落 / 标题）。
 * 列表、引用等非 textblock 返回 null：段落把手只对可整体润色/改写的文本块生效。
 */
export function textBlockAt(doc: Node, pos: number): TextBlockRange | null {
  const clamped = Math.max(0, Math.min(pos, doc.content.size));
  if (doc.childCount === 0) return null;
  const $pos = doc.resolve(clamped);
  // 文档末尾 resolve 可能落在 depth 0：回落到最后一个顶层块，保证末段仍可操作
  const index = $pos.depth >= 1 ? $pos.index(0) : Math.min($pos.index(0), doc.childCount - 1);
  const node = doc.child(index);
  if (!node || !node.isTextblock) return null;
  const blockStart = topLevelBlockStart(doc, index);
  const from = blockStart + 1;
  const to = blockStart + node.nodeSize - 1;
  return {
    index,
    from,
    to,
    blockStart,
    blockEnd: blockStart + node.nodeSize,
    text: doc.textBetween(from, to, '\n', '\n')
  };
}

/**
 * 在事务中把顶层块移动到目标块之前/之后。
 * 先删除源块，再用 mapping 映射目标插入点，避免源块在前时坐标偏移。
 * 返回 false 表示无需移动（同一索引或索引非法）。
 */
export function moveTopLevelBlock(
  tr: Transaction,
  fromIndex: number,
  targetIndex: number,
  after: boolean
): boolean {
  const doc = tr.doc;
  if (fromIndex === targetIndex) return false;
  if (fromIndex < 0 || targetIndex < 0 || fromIndex >= doc.childCount || targetIndex >= doc.childCount) {
    return false;
  }
  const source = doc.child(fromIndex);
  const target = doc.child(targetIndex);
  const sourceStart = topLevelBlockStart(doc, fromIndex);
  const targetStart = topLevelBlockStart(doc, targetIndex);
  let insertPos = targetStart + (after ? target.nodeSize : 0);
  tr.delete(sourceStart, sourceStart + source.nodeSize);
  insertPos = tr.mapping.map(insertPos);
  tr.insert(insertPos, source);
  return true;
}
