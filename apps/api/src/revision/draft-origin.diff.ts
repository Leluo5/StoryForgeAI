// W25b F5 §2.12 草稿来源段级对比：只比较 pid 与段落纯文本，不复制正文。
// 无法解析文档时返回 null，调用方按「未知」处理，不做批量覆盖。

const INLINE_TYPES = new Set(['text', 'em', 'strong', 'code', 'link']);

function textOf(node: unknown): string {
  if (node === null || typeof node !== 'object') return '';
  const record = node as { type?: string; text?: unknown; content?: unknown[] };
  if (record.type === 'text' && typeof record.text === 'string') return record.text;
  if (record.type && ['hard_break', 'image'].includes(record.type)) return record.type === 'image' ? '' : '\n';
  if (Array.isArray(record.content)) return record.content.map((child) => textOf(child)).join('');
  return '';
}

/** 收集块级 pid → 段落纯文本；文档结构非法时返回 null */
export function paragraphTextMap(document: unknown): Map<string, string> | null {
  if (!document || typeof document !== 'object') return null;
  const root = document as { type?: string; content?: unknown };
  if (root.type !== 'doc' || !Array.isArray(root.content)) return null;
  const map = new Map<string, string>();
  const walk = (node: unknown): void => {
    if (node === null || typeof node !== 'object') return;
    const record = node as { type?: string; attrs?: { pid?: unknown }; content?: unknown[] };
    if (typeof record.attrs?.pid === 'string' && record.type && !INLINE_TYPES.has(record.type)) {
      map.set(record.attrs.pid, textOf(record));
    }
    if (Array.isArray(record.content)) {
      for (const child of record.content) walk(child);
    }
  };
  walk(document);
  return map;
}

/** 返回新增或文本变化的段落 pid（保持 after 顺序） */
export function changedParagraphPids(before: unknown, after: unknown): string[] | null {
  const afterMap = paragraphTextMap(after);
  if (!afterMap) return null;
  const beforeMap = paragraphTextMap(before);
  if (!beforeMap) return Array.from(afterMap.keys());
  return Array.from(afterMap.entries())
    .filter(([pid, text]) => beforeMap.get(pid) !== text)
    .map(([pid]) => pid);
}
