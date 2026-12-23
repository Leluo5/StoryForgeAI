// M-Ed-6 T07：批注索引（纯函数）。
// 真源：02-技术方案 §四（位置解析与段落计数）/ §7.2、01 验收 D02/D06/D19。
// 职责：
//   - 把 AnnotationRef[] 按当前 ProseMirror 文档解析到段落：paragraph 锚点直接取 pid，
//     range 锚点按 offsetBase（doc / paragraph）换算，评论无 pid 时用文档偏移反查段落；
//   - 用锚点摘录校验原文，不一致标 stale（D19：stale 评论不显示边注点）；
//   - 多段覆盖：≤5 段时每段一个边注点，超过 5 段只在起止段显示，避免长评论刷屏；
//   - 段落索引按文档缓存 + 未变块结构共享，编辑后只重算被改块（F-03）；
//   - 不修改 doc、不产生 transaction；服务端不解析位置，全部在前端完成。
import type { AnnotationKind, AnnotationRef } from '@storyforge/contracts';
import type { Node } from 'prosemirror-model';

/** 多段覆盖上限：超过时不逐段铺点，只在起止段显示（02 §7.2） */
export const MAX_ANNOTATION_PARAGRAPHS = 5;

/** 只有段落与标题承载块级 pid（与 packages/editor-schema/pid.ts 一致） */
const PID_BLOCK_TYPES = new Set(['paragraph', 'heading']);

export interface ParagraphRange {
  pid: string;
  /** 段落内容起点（widget 落点） */
  from: number;
  /** 段落内容终点 */
  to: number;
  text: string;
}

export interface ParagraphIndex {
  /** 文档顺序，供二分定位 */
  paragraphs: ParagraphRange[];
  byPid: Map<string, ParagraphRange>;
}

export type AnnotationCounts = Record<AnnotationKind, number>;

export interface LocatedAnnotation {
  ref: AnnotationRef;
  /** 段内文本偏移（相对段首）；无法精确到段内时退化为 0..text.length */
  startOffset: number;
  endOffset: number;
  /** 原文与锚点摘录不一致，或位置无法解析 */
  stale: boolean;
}

export interface ParagraphAnnotations {
  pid: string;
  from: number;
  to: number;
  text: string;
  /** 命中本段的批注（含 stale / 非 active，供面板展示） */
  refs: LocatedAnnotation[];
  /** 仅统计 active 且非 stale 的批注（边注点计数口径） */
  counts: AnnotationCounts;
  /** 有效批注数（= counts 之和） */
  total: number;
  /** 本段存在 stale / 非 active 批注 */
  hasInactive: boolean;
}

export function emptyAnnotationCounts(): AnnotationCounts {
  return {
    comment: 0,
    character_mark: 0,
    plot_anchor: 0,
    foreshadow: 0,
    knowledge_citation: 0,
    consistency: 0,
    author_note: 0
  };
}

/** 子树内段落（偏移相对子树内容起点，便于换位置后直接平移） */
interface RelativeParagraphRange {
  pid: string;
  from: number;
  to: number;
  text: string;
}

interface SubtreeIndexEntry {
  /** 上次物化时的内容起点（绝对位置） */
  base: number;
  relative: readonly RelativeParagraphRange[];
  /** 按 base 算好的绝对区间；base 不变时直接复用，避免重复建对象 */
  absolute: readonly ParagraphRange[];
}

/** 同一文档实例只建一次索引（ProseMirror 文档不可变，doc 身份即内容身份） */
const documentIndexCache = new WeakMap<Node, ParagraphIndex>();

/** 块级子树缓存：编辑只换掉个别块，未变块直接复用相对偏移与文本 */
const subtreeIndexCache = new WeakMap<Node, SubtreeIndexEntry>();

function pidOf(node: Node): string | null {
  if (!PID_BLOCK_TYPES.has(node.type.name)) return null;
  const pid = node.attrs.pid;
  return typeof pid === 'string' && pid !== '' ? pid : null;
}

/** 采集子树内的 pid 段落，偏移以子树内容起点为 0（与全文遍历同一口径） */
function collectRelativeRanges(node: Node): RelativeParagraphRange[] {
  const ranges: RelativeParagraphRange[] = [];
  node.descendants((child, pos) => {
    if (!PID_BLOCK_TYPES.has(child.type.name)) return true;
    const pid = pidOf(child);
    // 段落 / 标题内不再嵌套带 pid 的块，无需继续下钻
    if (!pid) return false;
    ranges.push({ pid, from: pos + 1, to: pos + 1 + child.content.size, text: child.textContent });
    return false;
  });
  return ranges;
}

/** 取子树段落的绝对区间：同块同起点复用，起点变化只平移偏移（不重算 textContent） */
function subtreeRanges(node: Node, base: number): readonly ParagraphRange[] {
  const cached = subtreeIndexCache.get(node);
  if (cached && cached.base === base) return cached.absolute;
  const relative = cached ? cached.relative : collectRelativeRanges(node);
  const absolute = relative.map((range) => ({
    pid: range.pid,
    from: base + range.from,
    to: base + range.to,
    text: range.text
  }));
  subtreeIndexCache.set(node, { base, relative, absolute });
  return absolute;
}

/**
 * 建立段落 pid → 文档区间索引。
 * 同文档实例命中缓存；文档变更时按块结构共享增量重建——只有被编辑的块重算文本，
 * 其余块复用上次的相对偏移，整篇不再逐段重跑 `textContent`（F-03）。
 */
export function buildParagraphIndex(doc: Node): ParagraphIndex {
  const cached = documentIndexCache.get(doc);
  if (cached) return cached;
  const paragraphs: ParagraphRange[] = [];
  const content = doc.content;
  let pos = 0;
  for (let i = 0; i < content.childCount; i += 1) {
    const child = content.child(i);
    const start = pos;
    pos += child.nodeSize;
    if (PID_BLOCK_TYPES.has(child.type.name)) {
      const pid = pidOf(child);
      // 段落 / 标题内不再嵌套带 pid 的块，取到文本即可，不必下钻
      if (pid) paragraphs.push({ pid, from: start + 1, to: start + 1 + child.content.size, text: child.textContent });
      continue;
    }
    if (child.content.size === 0) continue;
    for (const range of subtreeRanges(child, start + 1)) paragraphs.push(range);
  }
  const index: ParagraphIndex = {
    paragraphs,
    byPid: new Map(paragraphs.map((paragraph) => [paragraph.pid, paragraph]))
  };
  documentIndexCache.set(doc, index);
  return index;
}

/** 文档位置反查段落：命中位置所在段；越界时取最近的段（保证评论偏移可降级解析） */
export function paragraphAt(index: ParagraphIndex, pos: number): ParagraphRange | undefined {
  const { paragraphs } = index;
  if (paragraphs.length === 0) return undefined;
  let lo = 0;
  let hi = paragraphs.length - 1;
  let candidate: ParagraphRange | undefined;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const paragraph = paragraphs[mid]!;
    if (paragraph.from <= pos) {
      candidate = paragraph;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  const found = candidate ?? paragraphs[0];
  if (!found) return undefined;
  // 位置落在段落间隔（块边界）时归到前一段；超过末段终点也归到末段。
  return found;
}

function normalizeText(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

/** 摘录校验：后端只返回 ≤120 字截断摘录，用包含匹配避免截断误判 */
function quoteMatches(actual: string, quote: string | undefined): boolean {
  if (!quote) return true;
  const expected = normalizeText(quote);
  if (!expected) return true;
  return normalizeText(actual).includes(expected);
}

function clampOffset(value: number, max: number): number {
  if (!Number.isFinite(value) || value < 0) return 0;
  return Math.min(Math.floor(value), max);
}

interface LocatedParagraphs {
  paragraphs: ParagraphRange[];
  stale: boolean;
  startOffset: number;
  endOffset: number;
}

function paragraphsBetween(
  index: ParagraphIndex,
  start: ParagraphRange,
  end: ParagraphRange
): ParagraphRange[] {
  const fromIndex = index.paragraphs.indexOf(start);
  const toIndex = index.paragraphs.indexOf(end);
  if (fromIndex < 0 || toIndex < 0 || toIndex < fromIndex) return [start];
  const covered = index.paragraphs.slice(fromIndex, toIndex + 1);
  if (covered.length <= MAX_ANNOTATION_PARAGRAPHS) return covered;
  // 超过 5 段只在起止段显示（D19），避免长评论刷屏
  const first = covered[0]!;
  const last = covered[covered.length - 1]!;
  return first === last ? [first] : [first, last];
}

function locateRange(index: ParagraphIndex, doc: Node, anchor: Extract<AnnotationRef['anchor'], { type: 'range' }>): LocatedParagraphs {
  if (anchor.offsetBase === 'doc') {
    const size = doc.content.size;
    const start = clampOffset(anchor.start, size);
    const end = clampOffset(anchor.end, size);
    const startParagraph = paragraphAt(index, start);
    if (!startParagraph) return { paragraphs: [], stale: true, startOffset: 0, endOffset: 0 };
    const endParagraph = end > start ? paragraphAt(index, end - 1) ?? startParagraph : startParagraph;
    const actual = end > start ? doc.textBetween(start, end, '\n', '\n') : '';
    const stale = end <= start || !quoteMatches(actual, anchor.quote);
    return {
      paragraphs: paragraphsBetween(index, startParagraph, endParagraph),
      stale,
      startOffset: Math.max(0, start - startParagraph.from),
      endOffset: Math.max(0, Math.min(end, startParagraph.to) - startParagraph.from)
    };
  }

  // offsetBase === 'paragraph'：段内相对偏移；起段优先，缺起段时用止段兜底
  const startParagraph =
    (anchor.start_pid ? index.byPid.get(anchor.start_pid) : undefined) ??
    (anchor.end_pid ? index.byPid.get(anchor.end_pid) : undefined);
  if (!startParagraph) return { paragraphs: [], stale: true, startOffset: 0, endOffset: 0 };
  const endParagraph = anchor.end_pid ? index.byPid.get(anchor.end_pid) ?? startParagraph : startParagraph;
  const length = startParagraph.text.length;
  const startOffset = clampOffset(anchor.start, length);
  const endOffset = Math.min(length, clampOffset(anchor.end, length));
  const actual = startParagraph.text.slice(startOffset, Math.max(startOffset, endOffset));
  const stale = !quoteMatches(actual, anchor.quote);
  return {
    paragraphs: paragraphsBetween(index, startParagraph, endParagraph),
    stale,
    startOffset,
    endOffset
  };
}

function locateAnnotation(index: ParagraphIndex, doc: Node, ref: AnnotationRef): LocatedParagraphs {
  const { anchor } = ref;
  if (anchor.type === 'paragraph') {
    const paragraph = index.byPid.get(anchor.pid);
    if (!paragraph) return { paragraphs: [], stale: true, startOffset: 0, endOffset: 0 };
    return {
      paragraphs: [paragraph],
      stale: !quoteMatches(paragraph.text, anchor.excerpt),
      startOffset: 0,
      endOffset: paragraph.text.length
    };
  }
  if (anchor.type === 'range') return locateRange(index, doc, anchor);
  // 整章批注没有段落落点：只在统一面板出现
  return { paragraphs: [], stale: false, startOffset: 0, endOffset: 0 };
}

/** 聚合时的段落裁剪区间（文档位置）；缺省聚合全篇 */
export interface ParagraphFilterRange {
  from: number;
  to: number;
}

export interface IndexAnnotationsOptions {
  /** 只聚合与该区间相交的段落（边注点按视口裁剪）；缺省聚合全篇 */
  range?: ParagraphFilterRange | undefined;
}

function intersectsRange(paragraph: ParagraphRange, range: ParagraphFilterRange): boolean {
  // 空段落（from === to）按点判断；非空段落按区间相交
  return paragraph.to >= range.from && paragraph.from <= range.to;
}

/**
 * 按段落聚合批注（纯函数）。
 * counts/total 只统计 active 且非 stale 的批注；refs 保留全部命中项供面板筛选。
 * 传 `options.range` 时只聚合与该区间相交的段落，视口外的段落不建对象（边注点路径）。
 */
export function indexAnnotations(
  doc: Node,
  annotations: readonly AnnotationRef[],
  index: ParagraphIndex = buildParagraphIndex(doc),
  options: IndexAnnotationsOptions = {}
): Map<string, ParagraphAnnotations> {
  const range = options.range;
  const result = new Map<string, ParagraphAnnotations>();
  for (const ref of annotations) {
    const located = locateAnnotation(index, doc, ref);
    if (located.paragraphs.length === 0) continue;
    const active = ref.state === 'active' && !ref.stale && !located.stale;
    for (const paragraph of located.paragraphs) {
      if (range && !intersectsRange(paragraph, range)) continue;
      let group = result.get(paragraph.pid);
      if (!group) {
        group = {
          pid: paragraph.pid,
          from: paragraph.from,
          to: paragraph.to,
          text: paragraph.text,
          refs: [],
          counts: emptyAnnotationCounts(),
          total: 0,
          hasInactive: false
        };
        result.set(paragraph.pid, group);
      }
      group.refs.push({
        ref,
        startOffset: located.startOffset,
        endOffset: located.endOffset,
        stale: located.stale || ref.stale
      });
      if (active) {
        group.counts[ref.kind] += 1;
        group.total += 1;
      } else {
        group.hasInactive = true;
      }
    }
  }
  return result;
}

/** 摘要签名：计数变化时边注点 widget 需要重建 */
export function countsSignature(group: ParagraphAnnotations): string {
  return [
    group.total,
    group.counts.comment,
    group.counts.character_mark,
    group.counts.knowledge_citation,
    group.counts.plot_anchor,
    group.counts.foreshadow,
    group.counts.consistency,
    group.counts.author_note,
    group.hasInactive ? 1 : 0
  ].join(':');
}

/** 边注点读屏文案：类型与数量，不只靠颜色（D16） */
export function gutterLabel(group: ParagraphAnnotations): string {
  const parts: string[] = [];
  if (group.counts.comment > 0) parts.push(`评论 ${group.counts.comment}`);
  if (group.counts.character_mark > 0) parts.push(`角色 ${group.counts.character_mark}`);
  if (group.counts.knowledge_citation > 0) parts.push(`知识引用 ${group.counts.knowledge_citation}`);
  if (group.counts.plot_anchor > 0) parts.push(`剧情 ${group.counts.plot_anchor}`);
  if (group.counts.foreshadow > 0) parts.push(`伏笔 ${group.counts.foreshadow}`);
  if (group.counts.consistency > 0) parts.push(`一致性 ${group.counts.consistency}`);
  if (group.counts.author_note > 0) parts.push(`作者注 ${group.counts.author_note}`);
  const detail = parts.length > 0 ? `：${parts.join('、')}` : '';
  return `本段有 ${group.total} 条批注${detail}`;
}

/** 引用到当前段落的落点（D08：跨段选区以起段为锚点，只建一条） */
export interface CitationTarget {
  paragraphPid: string;
  /** ≤120 字摘录；只保存摘录，不写正文 */
  excerpt: string;
  rangeStart?: number;
  rangeEnd?: number;
}

/**
 * 从光标 / 选区计算知识引用落点：
 * - 无选区：整段引用（不带 range）；
 * - 有选区：取起段内相对偏移，跨段时止于起段末尾（D08）；
 * - 光标不在带 pid 的块内时返回 undefined（由调用方提示）。
 */
export function resolveCitationTarget(
  doc: Node,
  from: number,
  to: number,
  index: ParagraphIndex = buildParagraphIndex(doc)
): CitationTarget | undefined {
  const paragraph = paragraphAt(index, from);
  if (!paragraph || !paragraph.pid) return undefined;
  if (to <= from) {
    return { paragraphPid: paragraph.pid, excerpt: paragraph.text.slice(0, 120) };
  }
  const startOffset = Math.max(0, Math.min(from - paragraph.from, paragraph.text.length));
  const endOffset = Math.max(startOffset, Math.min(to - paragraph.from, paragraph.text.length));
  const excerpt = paragraph.text.slice(startOffset, endOffset).slice(0, 120);
  return {
    paragraphPid: paragraph.pid,
    excerpt,
    rangeStart: startOffset,
    rangeEnd: endOffset
  };
}

/** 按 pid 找段落内容起点（跳转正文用）；找不到返回 undefined */
export function findParagraphPosition(doc: Node, pid: string): number | undefined {
  let position: number | undefined;
  doc.descendants((node, pos) => {
    if (position !== undefined) return false;
    if (!PID_BLOCK_TYPES.has(node.type.name)) return true;
    if (node.attrs.pid === pid) {
      position = pos + 1;
      return false;
    }
    return true;
  });
  return position;
}
