import type { Node } from 'prosemirror-model';

// ───────────────────────────── W1 · 5a 章内大纲 ─────────────────────────────
// 真源：产品方案 §四。
// 规则：
//   - 标题：富文本 H1–H3，按层级缩进；
//   - 场景分隔符：整段文本等于白名单标记（※ / * * * / *** / ◇◇◇）；
//   - 空段落默认不识别；「连续两个空段落视为场景」为可选项，标记为宽松；
//   - 只读解析，不写回标题/分隔符，不产生文档事务。

export const DEFAULT_SCENE_SEPARATORS = ['※', '* * *', '***', '◇◇◇'] as const;
export const OUTLINE_SUMMARY_CHARS = 12;
export const OUTLINE_WARN_THRESHOLD = 300;

export type ChapterOutlineKind = 'heading' | 'scene' | 'loose';

export interface ChapterOutlineItem {
  /** 稳定键：标题/场景所在段落 pid；无 pid 时回退到位置 */
  id: string;
  kind: ChapterOutlineKind;
  /** 标题层级（1–3）；场景为 0 */
  level: number;
  /** 展示文字：标题原文 / 场景 N · 摘要 */
  title: string;
  /** 场景序号（1 起） */
  sceneIndex?: number;
  /** 场景摘要（下一段首 12 字，或结尾取上一段末 12 字） */
  summary?: string;
  /** 分隔符位于末尾，摘要取自上一段末尾 */
  ending?: boolean;
  /** 段落 pid（跳转与当前项匹配用） */
  pid: string | null;
  /** 段落内容起点（文档位置） */
  pos: number;
}

export interface ChapterOutlineResult {
  items: ChapterOutlineItem[];
  /** 场景数量（不含标题） */
  sceneCount: number;
  /** 结构过多，建议拆分章节 */
  tooMany: boolean;
}

export interface ChapterOutlineOptions {
  separators?: readonly string[];
  /** 「连续两个空段落视为场景」，默认关 */
  looseEmptyParagraphs?: boolean;
}

interface BlockSnapshot {
  pid: string | null;
  pos: number;
  text: string;
  empty: boolean;
  headingLevel: number | null;
}

function collectBlocks(doc: Node): BlockSnapshot[] {
  const blocks: BlockSnapshot[] = [];
  doc.forEach((node, offset) => {
    const isHeading = node.type.name === 'heading';
    const level = isHeading ? Number(node.attrs.level ?? 1) : null;
    blocks.push({
      pid: typeof node.attrs.pid === 'string' ? (node.attrs.pid as string) : null,
      pos: offset + 1,
      text: node.textContent,
      empty: node.textContent.trim().length === 0,
      headingLevel: level
    });
  });
  return blocks;
}

function idOf(block: BlockSnapshot): string {
  return block.pid ?? `pos-${block.pos}`;
}

function firstChars(text: string, count: number): string {
  return text.trim().slice(0, count);
}

function lastChars(text: string, count: number): string {
  const trimmed = text.trim();
  return trimmed.slice(Math.max(0, trimmed.length - count));
}

function nextContent(blocks: BlockSnapshot[], index: number): BlockSnapshot | undefined {
  for (let cursor = index + 1; cursor < blocks.length; cursor += 1) {
    const block = blocks[cursor];
    if (block && !block.empty) return block;
  }
  return undefined;
}

function previousContent(blocks: BlockSnapshot[], index: number): BlockSnapshot | undefined {
  for (let cursor = index - 1; cursor >= 0; cursor -= 1) {
    const block = blocks[cursor];
    if (block && !block.empty) return block;
  }
  return undefined;
}

/**
 * 解析章内大纲（纯函数）。
 * 分隔符必须独占一段；行内出现的 ※ 不生效。
 */
export function parseChapterOutline(doc: Node, options: ChapterOutlineOptions = {}): ChapterOutlineResult {
  const separators = new Set((options.separators ?? DEFAULT_SCENE_SEPARATORS).map((item) => item.trim()));
  const blocks = collectBlocks(doc);
  const items: ChapterOutlineItem[] = [];
  let sceneCount = 0;

  for (let index = 0; index < blocks.length; index += 1) {
    const block = blocks[index];
    if (!block) continue;

    if (block.headingLevel !== null) {
      items.push({
        id: idOf(block),
        kind: 'heading',
        level: Math.min(3, Math.max(1, block.headingLevel)),
        title: block.text.trim() || `标题 ${items.length + 1}`,
        pid: block.pid,
        pos: block.pos
      });
      continue;
    }

    if (separators.has(block.text.trim())) {
      sceneCount += 1;
      const next = nextContent(blocks, index);
      const previous = previousContent(blocks, index);
      const ending = !next && Boolean(previous);
      const summary = next
        ? firstChars(next.text, OUTLINE_SUMMARY_CHARS)
        : previous
          ? lastChars(previous.text, OUTLINE_SUMMARY_CHARS)
          : '';
      items.push({
        id: idOf(block),
        kind: 'scene',
        level: 0,
        title: `场景 ${sceneCount}${summary ? ` · ${summary}` : ''}`,
        sceneIndex: sceneCount,
        ...(summary ? { summary } : {}),
        ...(ending ? { ending: true } : {}),
        pid: block.pid,
        pos: block.pos
      });
      continue;
    }

    // 宽松识别：连续两个空段落视为场景（默认关）
    if (options.looseEmptyParagraphs && block.empty) {
      const nextBlock = blocks[index + 1];
      if (nextBlock?.empty) {
        sceneCount += 1;
        const next = nextContent(blocks, index + 1);
        const summary = next ? firstChars(next.text, OUTLINE_SUMMARY_CHARS) : '';
        items.push({
          id: idOf(block),
          kind: 'loose',
          level: 0,
          title: `场景 ${sceneCount}${summary ? ` · ${summary}` : ''}`,
          sceneIndex: sceneCount,
          ...(summary ? { summary } : {}),
          pid: block.pid,
          pos: block.pos
        });
        // 跳过第二个空段落，避免同一处连续空段重复计数
        index += 1;
      }
    }
  }

  return {
    items,
    sceneCount,
    tooMany: items.length > OUTLINE_WARN_THRESHOLD
  };
}

/** 当前光标所在的最近大纲项（同一段落命中，或最近的前一项）；找不到返回 undefined */
export function currentOutlineItemId(items: readonly ChapterOutlineItem[], cursorPos: number): string | undefined {
  let current: string | undefined;
  for (const item of items) {
    if (item.pos <= cursorPos) current = item.id;
    else break;
  }
  return current;
}

/** 按 pid 找大纲项；pid 消失时退到最近位置项 */
export function findOutlineItem(
  items: readonly ChapterOutlineItem[],
  target: { id?: string | null; pid?: string | null; pos?: number }
): ChapterOutlineItem | undefined {
  if (target.id) {
    const byId = items.find((item) => item.id === target.id);
    if (byId) return byId;
  }
  if (target.pid) {
    const byPid = items.find((item) => item.pid === target.pid);
    if (byPid) return byPid;
  }
  if (target.pos !== undefined) {
    const index = currentOutlineItemId(items, target.pos);
    return items.find((item) => item.id === index) ?? items[0];
  }
  return undefined;
}
