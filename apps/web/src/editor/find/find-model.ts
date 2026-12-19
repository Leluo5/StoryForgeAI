import type { Node } from 'prosemirror-model';

// ───────────────────────────── W1 · 5b 章内查找模型 ─────────────────────────────
// 真源：docs/01-产品与设计/写作工作台正文编辑器W1-W4产品方案与交互设计.md §五。
// 边界：
//   - 只在当前章节内查找，不跨段；命中按段落内文本计算，跨段构造不计入；
//   - 命中上限 1000，超出时提示缩小关键词并禁用全部替换；
//   - 只读纯函数，不产生 ProseMirror 事务、不触发保存。

/** 命中上限（§5.3 / §5.7） */
export const FIND_MATCH_LIMIT = 1000;
/** 输入防抖（§5.7） */
export const FIND_DEBOUNCE_MS = 150;
/** 正则执行耗时上限（§5.3：超过 200ms 提示表达式过于复杂） */
export const FIND_REGEX_BUDGET_MS = 200;

export interface FindOptions {
  /** 区分大小写（仅影响拉丁字母） */
  caseSensitive: boolean;
  /** 全词匹配（仅对拉丁字母/数字生效） */
  wholeWord: boolean;
  /** 正则模式（默认只查找，不做捕获组替换） */
  regex: boolean;
}

export const DEFAULT_FIND_OPTIONS: FindOptions = {
  caseSensitive: false,
  wholeWord: false,
  regex: false
};

export interface FindMatch {
  /** 文档位置（含） */
  from: number;
  /** 文档位置（不含） */
  to: number;
  /** 命中原文 */
  text: string;
  /** 命中所在段落 pid（用于失效提示与跳转兜底） */
  pid: string | null;
}

export interface FindResult {
  matches: FindMatch[];
  /** 命中数超过上限，matches 已截断 */
  truncated: boolean;
  /** 本次查找耗时（毫秒） */
  durationMs: number;
  /** 实际总数（截断时可能大于 matches.length） */
  total: number;
}

export class FindPatternError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'FindPatternError';
  }
}

interface TextBlock {
  pid: string | null;
  text: string;
  /** 每个字符对应的文档位置；surrogate pair 与 ProseMirror 位置仍按 UTF-16 单元对齐 */
  positions: number[];
}

/** 拉丁字母 / 数字 / 下划线：全词匹配只对这类字符生效（§5.3） */
const WORD_CHAR = /[A-Za-z0-9_]/;

export function isLatinQuery(query: string): boolean {
  return query.length > 0 && !/[\u3400-\u9fff\uf900-\ufaff]/.test(query);
}

export function hasCjk(text: string): boolean {
  return /[\u3400-\u9fff\uf900-\ufaff]/.test(text);
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** 收集可查找的顶层文本块：只包含段落与标题，不包含批注/装饰 widget */
export function collectTextBlocks(doc: Node): TextBlock[] {
  const blocks: TextBlock[] = [];
  doc.descendants((node, pos) => {
    if (!node.isTextblock) return true;
    if (node.type.name !== 'paragraph' && node.type.name !== 'heading') return false;
    const pid = typeof node.attrs.pid === 'string' ? (node.attrs.pid as string) : null;
    let text = '';
    const positions: number[] = [];
    node.forEach((child, offset) => {
      const start = pos + 1 + offset;
      if (child.isText) {
        const value = child.text ?? '';
        text += value;
        for (let index = 0; index < value.length; index += 1) positions.push(start + index);
        return;
      }
      if (child.type.name === 'hard_break') {
        text += '\n';
        positions.push(start);
        return;
      }
      // 行内原子节点（如角色提及）不参与文本查找，用占位符保持偏移可映射
      if (child.isInline) {
        text += '\uFFFC';
        positions.push(start);
      }
    });
    blocks.push({ pid, text, positions });
    return false;
  });
  return blocks;
}

function boundaryOk(text: string, start: number, end: number): boolean {
  const before = start > 0 ? text[start - 1] ?? '' : '';
  const after = end < text.length ? text[end] ?? '' : '';
  return !WORD_CHAR.test(before) && !WORD_CHAR.test(after);
}

interface RawMatch {
  start: number;
  end: number;
}

function rawMatches(text: string, query: string, options: FindOptions): RawMatch[] {
  const result: RawMatch[] = [];
  if (options.regex) {
    let pattern: RegExp;
    const flags = `g${options.caseSensitive ? '' : 'i'}`;
    try {
      pattern = new RegExp(query, flags);
    } catch (cause) {
      throw new FindPatternError(cause instanceof Error ? cause.message : '正则表达式无效');
    }
    for (;;) {
      const match = pattern.exec(text);
      if (!match) break;
      // 零宽匹配不产生可替换区间，跳过并推进，避免死循环
      if (match[0].length === 0) {
        pattern.lastIndex += 1;
        if (pattern.lastIndex > text.length) break;
        continue;
      }
      result.push({ start: match.index, end: match.index + match[0].length });
    }
  } else {
    const pattern = new RegExp(escapeRegExp(query), `g${options.caseSensitive ? '' : 'i'}`);
    for (;;) {
      const match = pattern.exec(text);
      if (!match) break;
      result.push({ start: match.index, end: match.index + match[0].length });
    }
  }
  if (!options.wholeWord || !isLatinQuery(query)) return result;
  return result.filter((match) => boundaryOk(text, match.start, match.end));
}

/**
 * 在当前文档内查找（纯函数）。
 * 不跨段：每个段落/标题独立执行，命中不会跨越 block 边界。
 */
export function collectFindMatches(doc: Node, query: string, options: FindOptions = DEFAULT_FIND_OPTIONS): FindResult {
  const startedAt = Date.now();
  if (query.length === 0) {
    return { matches: [], truncated: false, durationMs: 0, total: 0 };
  }
  const blocks = collectTextBlocks(doc);
  const matches: FindMatch[] = [];
  let total = 0;
  let truncated = false;
  for (const block of blocks) {
    const found = rawMatches(block.text, query, options);
    for (const item of found) {
      total += 1;
      if (matches.length >= FIND_MATCH_LIMIT) {
        truncated = true;
        break;
      }
      const from = block.positions[item.start];
      const last = block.positions[item.end - 1];
      if (from === undefined || last === undefined) continue;
      matches.push({
        from,
        to: last + 1,
        text: block.text.slice(item.start, item.end),
        pid: block.pid
      });
    }
    if (truncated) break;
  }
  const durationMs = Date.now() - startedAt;
  if (durationMs > FIND_REGEX_BUDGET_MS) {
    throw new FindPatternError('表达式过于复杂，请简化');
  }
  return { matches, truncated, durationMs, total: truncated ? FIND_MATCH_LIMIT + 1 : total };
}

/** 当前命中在正文中的位置；替换后选择「原位置之后的下一个命中」 */
export function nextIndexAfterReplace(matches: FindMatch[], _replacedFrom: number, replacedTo: number): number {
  const index = matches.findIndex((match) => match.from >= replacedTo);
  return index < 0 ? 0 : index;
}
