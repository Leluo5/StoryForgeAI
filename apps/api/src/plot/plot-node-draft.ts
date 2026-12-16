// W17 T08 节点到正文：接受起草结果后挑选锚点段落的纯规则。
// 输入均为章节 ProseMirror 文档（JSON），不读写数据库，便于单测与性能门禁。

interface BlockNode {
  type?: string;
  attrs?: { pid?: unknown };
  content?: unknown[];
  text?: unknown;
}

const PID_BLOCK_TYPES = new Set(['paragraph', 'heading']);
const MAX_EXCERPT = 120;

function isPidBlock(node: BlockNode): boolean {
  return typeof node.type === 'string' && PID_BLOCK_TYPES.has(node.type);
}

function textOf(node: BlockNode): string {
  if (typeof node.text === 'string') return node.text;
  if (!Array.isArray(node.content)) return '';
  let out = '';
  for (const child of node.content) {
    if (child && typeof child === 'object') out += textOf(child as BlockNode);
  }
  return out;
}

/** 按文档顺序收集块级 pid（paragraph / heading），去重保序 */
export function collectBlockPids(document: unknown): string[] {
  const pids: string[] = [];
  const seen = new Set<string>();
  const walk = (node: unknown): void => {
    if (!node || typeof node !== 'object') return;
    const block = node as BlockNode;
    const pid = block.attrs?.pid;
    if (isPidBlock(block) && typeof pid === 'string' && pid.length > 0 && !seen.has(pid)) {
      seen.add(pid);
      pids.push(pid);
    }
    if (Array.isArray(block.content)) {
      for (const child of block.content) walk(child);
    }
  };
  walk(document);
  return pids;
}

/** 取指定 pid 段落的文本（段首摘要来源），找不到返回空串 */
export function blockTextByPid(document: unknown, pid: string): string {
  let found = '';
  const walk = (node: unknown): boolean => {
    if (!node || typeof node !== 'object') return false;
    const block = node as BlockNode;
    if (isPidBlock(block) && block.attrs?.pid === pid) {
      found = textOf(block).trim();
      return true;
    }
    if (Array.isArray(block.content)) {
      for (const child of block.content) {
        if (walk(child)) return true;
      }
    }
    return false;
  };
  walk(document);
  return found;
}

/**
 * 挑选接受起草结果后的锚点段落：
 * 1. 显式指定的 pid 在文档中存在 → 用它；
 * 2. 本次接受新增的首个段落（after 中有、before 中没有）；
 * 3. 兜底取接受后文档的首个块级段落；
 * 4. 文档没有任何块级 pid → null（不建锚点，返回 skipped 原因）。
 */
export function pickDraftAnchorPid(
  beforePids: readonly string[],
  afterPids: readonly string[],
  preferred?: string | null
): string | null {
  if (preferred && afterPids.includes(preferred)) return preferred;
  const before = new Set(beforePids);
  for (const pid of afterPids) {
    if (!before.has(pid)) return pid;
  }
  return afterPids[0] ?? null;
}

/** 段首摘要：压平空白后截断 120 字符，空段落返回空串 */
export function draftAnchorExcerpt(text: string): string {
  const normalized = text.replace(/\s+/g, ' ').trim();
  return normalized.length > MAX_EXCERPT ? normalized.slice(0, MAX_EXCERPT) : normalized;
}
