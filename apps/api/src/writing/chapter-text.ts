// ============================================================================
// W21 T01/T04 · 章节正文纯文本与命中定位（纯函数，无 IO）
// 依据：docs/01-产品与设计/章节导航强化设计.md §四 树内搜索
// 口径：
//   - search_text 与导航字数都只读 ProseMirror text 节点，不解析 Markdown。
//   - 命中定位返回段落 pid，前端用既有 ?pid= 高亮；不再造第二套高亮协议。
//   - 片段取命中词前后各 20 字，超出边界自动收缩。
// ============================================================================

export interface ParagraphText {
  pid: string;
  text: string;
}

export interface ParagraphHit {
  paragraph_pid: string;
  snippet: string;
  offset: number;
}

const SNIPPET_RADIUS = 20;

function nodeText(node: unknown): string {
  if (node == null || typeof node !== 'object') return '';
  const record = node as Record<string, unknown>;
  return typeof record.text === 'string' ? record.text : '';
}

/** 递归抽取纯文本；块级节点之间用换行分隔，块内文本直接拼接 */
export function extractPlainText(node: unknown): string {
  if (node == null || typeof node !== 'object') return '';
  const record = node as Record<string, unknown>;
  const own = nodeText(record);
  const children = Array.isArray(record.content) ? record.content : [];
  if (children.length === 0) return own;
  const type = typeof record.type === 'string' ? record.type : '';
  // 只在块容器之间换行；段落内的多个 text 节点必须直接拼接
  const separator = type === 'doc' || type === 'list' || type === 'table' ? '\n' : '';
  return own + children.map(extractPlainText).join(separator).trimEnd();
}

/** 提取顶层块（段落 / 标题）的 pid 与纯文本；容器块向下展开 */
export function listParagraphs(document: unknown): ParagraphText[] {
  const out: ParagraphText[] = [];
  const visit = (node: unknown): void => {
    if (node == null || typeof node !== 'object') return;
    const record = node as Record<string, unknown>;
    const type = typeof record.type === 'string' ? record.type : '';
    const children = Array.isArray(record.content) ? record.content : [];
    if (type === 'paragraph' || type === 'heading') {
      const attrs = record.attrs && typeof record.attrs === 'object'
        ? (record.attrs as Record<string, unknown>)
        : {};
      const pid = typeof attrs.pid === 'string' ? attrs.pid : '';
      out.push({ pid, text: extractPlainText(record) });
      return;
    }
    for (const child of children) visit(child);
  };
  visit(document);
  return out;
}

/** 命中片段：命中词前后各 20 字，长文本用省略号标识截断 */
export function buildSnippet(text: string, index: number, length: number): string {
  const start = Math.max(0, index - SNIPPET_RADIUS);
  const end = Math.min(text.length, index + length + SNIPPET_RADIUS);
  const prefix = start > 0 ? '…' : '';
  const suffix = end < text.length ? '…' : '';
  return `${prefix}${text.slice(start, end)}${suffix}`;
}

/** 在段落集合里找首个命中（大小写不敏感）；没有命中返回 null */
export function findParagraphHit(paragraphs: ParagraphText[], query: string): ParagraphHit | null {
  const needle = query.trim().toLocaleLowerCase();
  if (!needle) return null;
  for (const paragraph of paragraphs) {
    const index = paragraph.text.toLocaleLowerCase().indexOf(needle);
    if (index >= 0) {
      return {
        paragraph_pid: paragraph.pid,
        snippet: buildSnippet(paragraph.text, index, needle.length),
        offset: index
      };
    }
  }
  return null;
}

/** 转义 SQL LIKE 通配符，供 search_text ILIKE 使用 */
export function escapeLikePattern(value: string): string {
  return value.replace(/[\\%_]/g, (char) => `\\${char}`);
}

/** 用于导航字数与 search_text 的正文纯文本（空白折叠，保留换行） */
export function normalizePlainText(value: string): string {
  return value
    .split('\n')
    .map((line) => line.trim().replace(/[ \t]+/g, ' '))
    .filter((line) => line.length > 0)
    .join('\n');
}
