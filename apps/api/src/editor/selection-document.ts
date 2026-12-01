/**
 * 选区字符坐标 → 正文文本片段。
 *
 * 约定：字符偏移按 ProseMirror 顶层 block 的文本顺序拼接，**不额外插入段落分隔符**。
 * 发起校验（selection-task.service）与 worker 生成（ai-task.processor）必须共用本函数，
 * 否则 from/to、selection_text 与生成上下文会错位。
 */

interface DocumentNode {
  type?: string;
  text?: string;
  content?: DocumentNode[];
}

export interface SelectionDocumentText {
  /** 与 from/to 对应的选区文本（不含段落分隔符） */
  selectionText: string;
  /** 选区字符数 */
  selectionLength: number;
  /** 全文按 block 顺序拼接的字符数 */
  documentLength: number;
  /** 选区前文，供上下文窗口使用 */
  windowBefore: string;
  /** 选区后文，供上下文窗口使用 */
  windowAfter: string;
}

function collectText(node: DocumentNode): string {
  let text = '';
  for (const child of node.content ?? []) {
    if (child.type === 'text' && typeof child.text === 'string') text += child.text;
    else if (child.content) text += collectText(child);
  }
  return text;
}

/**
 * 读取 [from, to) 的正文文本与前后窗口。
 * 调用方需保证 0 <= from <= to <= documentLength；越界由调用方按业务错误处理。
 */
export function readSelectionFromDocument(
  document: unknown,
  from: number,
  to: number
): SelectionDocumentText {
  const root = document as DocumentNode | undefined;
  let cursor = 0;
  let selectionText = '';
  let beforeText = '';
  let afterText = '';

  for (const block of root?.content ?? []) {
    const blockText =
      block.type === 'text' && typeof block.text === 'string' ? block.text : collectText(block);
    const start = cursor;
    const end = cursor + blockText.length;
    cursor = end;

    if (end <= from) {
      beforeText += blockText;
      continue;
    }
    if (start >= to) {
      afterText += blockText;
      continue;
    }

    const localFrom = Math.max(0, from - start);
    const localTo = Math.min(blockText.length, to - start);
    if (localTo > localFrom) selectionText += blockText.slice(localFrom, localTo);
    if (localFrom > 0) beforeText += blockText.slice(0, localFrom);
    if (localTo < blockText.length) afterText += blockText.slice(localTo);
  }

  return {
    selectionText,
    selectionLength: selectionText.length,
    documentLength: cursor,
    windowBefore: beforeText,
    windowAfter: afterText
  };
}