/**
 * 选区 ProseMirror 位置 → 正文文本片段。
 *
 * 约定：`from` / `to` 是 **ProseMirror 文档位置**（含节点边界），不是纯文本偏移；
 * 不能把 `to - from` 直接当字符数。本函数按文档树逐节点累计位置，把位置映射回
 * 文本偏移，再切出选区文本。
 *
 * 文本拼接口径与前端 `doc.textBetween(from, to, '\n', '\n')` 对齐：
 * 顶层 block 之间插入 `\n`，`hard_break` 记为 `\n`，其他叶子节点记为 `\uFFFC`。
 *
 * 边界位置（一个 block 的结束同时是下一个 block 的开始）需要两种偏移：
 * `from` 取分隔符之后的 start 偏移，`to` 取分隔符之前的 end 偏移，
 * 避免选区恰好落在块边界时多带或少带换行。
 *
 * 发起校验（selection-task.service）与 worker 生成（ai-task.processor）必须共用本函数，
 * 否则 from/to、selection_text 与生成上下文会错位。
 */

interface DocumentNode {
  type?: string;
  text?: string;
  content?: DocumentNode[];
}

export interface SelectionDocumentText {
  /** 与 from/to 对应的选区文本（block 之间含 \n） */
  selectionText: string;
  /** 选区字符数（按 code unit 计） */
  selectionLength: number;
  /** 全文按 block 顺序拼接的字符数 */
  documentLength: number;
  /** 选区前文，供上下文窗口使用 */
  windowBefore: string;
  /** 选区后文，供上下文窗口使用 */
  windowAfter: string;
}

/** 与 ProseMirror 的 nodeSize 一致：text 为文本长度，hard_break 为 1，其余为 2 + 子节点尺寸。 */
export function nodeSize(node: DocumentNode): number {
  if (node.type === 'text') return node.text?.length ?? 0;
  if (node.type === 'hard_break') return 1;
  const children = Array.isArray(node.content) ? node.content : [];
  return 2 + children.reduce((sum, child) => sum + nodeSize(child), 0);
}

/** 文档内容尺寸（不含 doc 根节点自身的边界），与 `doc.content.size` 一致。 */
export function documentSize(document: unknown): number {
  const root = document as DocumentNode | undefined;
  const blocks = Array.isArray(root?.content) ? root.content : [];
  return blocks.reduce((sum, block) => sum + nodeSize(block), 0);
}

interface TextMap {
  text: string;
  /** `from` 使用的偏移：块边界取分隔符之后 */
  startOffsets: Int32Array;
  /** `to` 使用的偏移：块边界取分隔符之前 */
  endOffsets: Int32Array;
}

/** 编辑器 schema 中的块级容器：即使无子节点也占 2 个位置。 */
const BLOCK_TYPES = new Set([
  'paragraph',
  'heading',
  'blockquote',
  'bullet_list',
  'ordered_list',
  'list_item',
  'code_block'
]);

function buildTextMap(document: unknown): TextMap {
  const root = document as DocumentNode | undefined;
  const blocks = Array.isArray(root?.content) ? root.content : [];
  const size = documentSize(document);
  const startOffsets = new Int32Array(size + 2).fill(-1);
  const endOffsets = new Int32Array(size + 2).fill(-1);

  const state = { text: '' };
  let pos = 0;

  for (let index = 0; index < blocks.length; index += 1) {
    if (index > 0) {
      // 边界位置：to 不包含分隔符，from 从分隔符之后开始
      endOffsets[pos] = state.text.length;
      state.text += '\n';
      startOffsets[pos] = state.text.length;
    } else {
      startOffsets[pos] = 0;
      endOffsets[pos] = 0;
    }
    pos = appendNode(blocks[index]!, pos, state, startOffsets, endOffsets);
  }
  startOffsets[pos] = state.text.length;
  endOffsets[pos] = state.text.length;

  fillMissing(startOffsets);
  fillMissing(endOffsets);

  return { text: state.text, startOffsets, endOffsets };
}

function fillMissing(offsets: Int32Array): void {
  let last = 0;
  for (let i = 0; i < offsets.length; i += 1) {
    const value = offsets[i]!;
    if (value < 0) offsets[i] = last;
    else last = value;
  }
}

function appendNode(
  node: DocumentNode,
  pos: number,
  state: { text: string },
  startOffsets: Int32Array,
  endOffsets: Int32Array
): number {
  if (node.type === 'text') {
    const text = node.text ?? '';
    for (let i = 0; i <= text.length; i += 1) {
      startOffsets[pos + i] = state.text.length + i;
      endOffsets[pos + i] = state.text.length + i;
    }
    state.text += text;
    return pos + text.length;
  }

  if (node.type === 'hard_break') {
    startOffsets[pos] = state.text.length;
    endOffsets[pos] = state.text.length;
    state.text += '\n';
    startOffsets[pos + 1] = state.text.length;
    endOffsets[pos + 1] = state.text.length;
    return pos + 1;
  }

  const children = Array.isArray(node.content) ? node.content : [];
  if (!BLOCK_TYPES.has(node.type ?? '') && children.length === 0) {
    // 其他叶子节点（如 horizontal_rule）在 textBetween 中以 leafText 呈现，这里用对象替换符占 1 位
    startOffsets[pos] = state.text.length;
    endOffsets[pos] = state.text.length;
    state.text += '\uFFFC';
    startOffsets[pos + 1] = state.text.length;
    endOffsets[pos + 1] = state.text.length;
    return pos + 1;
  }

  if (startOffsets[pos]! < 0) startOffsets[pos] = state.text.length;
  if (endOffsets[pos]! < 0) endOffsets[pos] = state.text.length;
  let childPos = pos + 1;
  for (const child of children) {
    childPos = appendNode(child, childPos, state, startOffsets, endOffsets);
  }
  startOffsets[childPos] = state.text.length;
  endOffsets[childPos] = state.text.length;
  return childPos + 1;
}

/**
 * 读取 [from, to) 的正文文本与前后窗口。
 * 调用方需保证 0 <= from <= to <= documentSize(document)；越界由调用方按业务错误处理。
 */
export function readSelectionFromDocument(
  document: unknown,
  from: number,
  to: number
): SelectionDocumentText {
  const { text, startOffsets, endOffsets } = buildTextMap(document);
  const maxPos = Math.max(0, startOffsets.length - 1);
  const safeFrom = Math.max(0, Math.min(from, maxPos));
  const safeTo = Math.max(safeFrom, Math.min(to, maxPos));
  const fromOffset = startOffsets[safeFrom]!;
  const toOffset = endOffsets[safeTo]!;

  const selectionText = text.slice(fromOffset, toOffset);
  return {
    selectionText,
    selectionLength: selectionText.length,
    documentLength: text.length,
    windowBefore: text.slice(0, fromOffset),
    windowAfter: text.slice(toOffset)
  };
}
