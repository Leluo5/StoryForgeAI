// ============================================================================
// M-Ed-7 A-5 · Markdown 导入的知识引用块（纯函数，无 IO）
// 依据：docs/04-功能交付档案/M-Ed-7-工作台六项/README.md §四.2 补齐切片、
//       docs/04-功能交付档案/M-Ed-6-正文批注与知识引用/02-技术方案.md §3.1（引用落 paragraph_pid）
//
// 标记语法：`[[kb:条目标题]]`（标题经 title_key 归一后精确匹配知识条目）
// 口径：
//   - 命中条目：标记从正文移除，引用锚定「标记所在段落」，整段引用（range 为空）；
//   - 未命中 / 同名多条：标记原样保留在正文，不静默丢信息，由响应回报标题；
//   - 段落定位用一次性哨兵：Markdown 转文档前替换标记，转换后按哨兵找回 pid，
//     再从文档 JSON 中抹掉哨兵，避免按文本反查段落（同文重复段落会串）。
// ============================================================================

/** 引用块标记：`[[kb:标题]]`；标题 ≤200 字，不允许跨行与嵌套方括号 */
export const KNOWLEDGE_CITATION_MARKER = /\[\[kb:([^[\]\n]{1,200})\]\]/g;

const SENTINEL_START = '\uE000';
const SENTINEL_END = '\uE001';
const SENTINEL_PATTERN = /\uE000(\d+)\uE001/g;

export interface CitationMarker {
  /** 标记在本章内的序号（与哨兵编号一致） */
  index: number;
  /** 原始标题（已 trim） */
  title: string;
  /** 原文标记，未命中时用于还原 */
  raw: string;
  /** 一次性哨兵，仅用于段落定位 */
  sentinel: string;
}

export interface ScannedMarkdown {
  /** 标记已替换为哨兵后的 Markdown */
  markdown: string;
  markers: CitationMarker[];
}

/** 扫描 Markdown 中的知识引用块标记，并把它们替换为定位哨兵 */
export function scanCitationMarkers(markdown: string): ScannedMarkdown {
  const markers: CitationMarker[] = [];
  const replaced = markdown.replace(KNOWLEDGE_CITATION_MARKER, (raw: string, rawTitle: string) => {
    const title = rawTitle.trim();
    // 空标题不算引用块，原样保留
    if (!title) return raw;
    const index = markers.length;
    const sentinel = `${SENTINEL_START}${index}${SENTINEL_END}`;
    markers.push({ index, title, raw, sentinel });
    return sentinel;
  });
  return { markdown: replaced, markers };
}

/** 把未解析的哨兵还原成原文标记（正文不丢信息） */
export function restoreUnresolvedMarkers(
  markdown: string,
  markers: CitationMarker[],
  unresolved: ReadonlySet<number>
): string {
  if (unresolved.size === 0) return markdown;
  let output = markdown;
  for (const marker of markers) {
    if (!unresolved.has(marker.index)) continue;
    output = output.split(marker.sentinel).join(marker.raw);
  }
  return output;
}

export interface CitationBindings {
  /** 抹掉哨兵后的文档（可直接落库） */
  document: Record<string, unknown>;
  /** 标记序号 → 段落 pid */
  pids: Map<number, string>;
}

/**
 * 从文档 JSON 中抹掉哨兵，并记录每个哨兵落在哪个段落的 pid。
 * 只处理 `text` 节点；`paragraph` / `heading` 自带 `attrs.pid`，容器块向下透传。
 */
export function bindCitationSentinels(document: unknown, markers: CitationMarker[]): CitationBindings {
  const pids = new Map<number, string>();
  const rawByIndex = new Map(markers.map((marker) => [marker.index, marker.raw]));

  const stripText = (text: string, pid: string): string =>
    text.replace(SENTINEL_PATTERN, (_match, digits: string) => {
      const index = Number(digits);
      if (!pid) return rawByIndex.get(index) ?? '';
      pids.set(index, pid);
      return '';
    });

  const visit = (node: unknown, currentPid: string): unknown => {
    if (node === null || typeof node !== 'object') return node;
    const record = node as Record<string, unknown>;
    const type = typeof record.type === 'string' ? record.type : '';
    const attrs = record.attrs && typeof record.attrs === 'object'
      ? (record.attrs as Record<string, unknown>)
      : {};
    const pid = (type === 'paragraph' || type === 'heading') && typeof attrs.pid === 'string'
      ? attrs.pid
      : currentPid;
    if (typeof record.text === 'string') {
      return { ...record, text: stripText(record.text, pid) };
    }
    if (Array.isArray(record.content)) {
      return { ...record, content: record.content.map((child) => visit(child, pid)) };
    }
    return record;
  };

  return { document: visit(document, '') as Record<string, unknown>, pids };
}
