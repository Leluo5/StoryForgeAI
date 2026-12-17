// M-Ed-6 T07：段落边注点装饰源。
// 真源：02-技术方案 §7.2 / §八、01 验收 D02/D06/D16/D19。
// 规则：
//   - 每个「可见且有有效批注」的段落生成一个 Decoration.widget，放在段首；
//   - widget 只开统一批注面板：不移动光标、不参与选区、不写 doc、不 dispatch；
//   - 只对视口区间（view.viewport / 视口插件区间）内的段落生成，2 万字 / 500 锚点也不铺满屏；
//   - 计数变化时 widget key 变化，触发重建；注释数据未变时命中缓存。
import type { AnnotationRef } from '@storyforge/contracts';
import type { Node } from 'prosemirror-model';
import type { EditorState } from 'prosemirror-state';
import { Decoration, DecorationSet } from 'prosemirror-view';
import {
  buildParagraphIndex,
  countsSignature,
  gutterLabel,
  indexAnnotations,
  type ParagraphAnnotations
} from './annotation-index';

export const ANNOTATION_GUTTER_CLASS = 'annotation-gutter';
/** 边注点上承载段落 pid 的属性（点击后打开统一面板） */
export const ANNOTATION_GUTTER_DATA_ATTR = 'data-annotation-pid';

export interface DecorationRange {
  from: number;
  to: number;
}

export interface BuildAnnotationGutterOptions {
  /** 视口 ± buffer 的文档区间；缺省为全文档 */
  range?: DecorationRange | undefined;
  /** 单帧 widget 上限；缺省不限 */
  maxWidgets?: number | undefined;
  /** 点击边注点：打开统一批注面板（不移动光标） */
  onOpen?: ((pid: string) => void) | undefined;
}

function normalizeRange(doc: Node, range: DecorationRange | undefined): DecorationRange {
  const size = doc.content.size;
  if (!range) return { from: 0, to: size };
  const from = Math.min(Math.max(0, range.from), size);
  const to = Math.min(Math.max(from, range.to), size);
  return { from, to };
}

function intersects(group: ParagraphAnnotations, range: DecorationRange): boolean {
  // 空段落（from === to）按点判断；非空段落按区间相交
  return group.to >= range.from && group.from <= range.to;
}

function createGutterWidget(group: ParagraphAnnotations, onOpen?: (pid: string) => void): HTMLElement {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = ANNOTATION_GUTTER_CLASS;
  button.setAttribute(ANNOTATION_GUTTER_DATA_ATTR, group.pid);
  button.dataset.annotationCount = String(group.total);
  const label = gutterLabel(group);
  button.setAttribute('aria-label', label);
  button.title = label;
  const dot = document.createElement('span');
  dot.className = 'annotation-gutter__dot';
  dot.setAttribute('aria-hidden', 'true');
  const count = document.createElement('span');
  count.className = 'annotation-gutter__count';
  count.textContent = String(group.total);
  button.append(dot, count);
  // 阻止编辑器把点击当作光标定位 / 选区操作（§7.2）
  button.addEventListener('mousedown', (event) => {
    event.preventDefault();
    event.stopPropagation();
  });
  button.addEventListener('click', (event) => {
    event.preventDefault();
    event.stopPropagation();
    onOpen?.(group.pid);
  });
  return button;
}

/**
 * 纯函数：生成段落边注点装饰。不修改 doc，也不创建 transaction。
 * 只渲染 active 且非 stale 的批注；stale / 已解除 / 来源缺失只在统一面板可见（D19）。
 */
export function buildAnnotationGutter(
  doc: Node,
  annotations: readonly AnnotationRef[] | undefined,
  options: BuildAnnotationGutterOptions = {}
): DecorationSet {
  if (!annotations || annotations.length === 0) return DecorationSet.empty;
  const index = buildParagraphIndex(doc);
  const groups = indexAnnotations(doc, annotations, index);
  if (groups.size === 0) return DecorationSet.empty;
  const { from, to } = normalizeRange(doc, options.range);
  const maxWidgets = options.maxWidgets === undefined ? Number.POSITIVE_INFINITY : Math.max(0, Math.floor(options.maxWidgets));
  if (maxWidgets === 0) return DecorationSet.empty;

  // Map 按批注首次出现顺序插入；按段落位置排序保证装饰顺序稳定
  const ordered = [...groups.values()]
    .filter((group) => group.total > 0 && intersects(group, { from, to }))
    .sort((a, b) => a.from - b.from);
  const decorations: Decoration[] = [];
  for (const group of ordered) {
    if (decorations.length >= maxWidgets) break;
    decorations.push(
      Decoration.widget(group.from, () => createGutterWidget(group, options.onOpen), {
        side: -1,
        ignoreSelection: true,
        key: `annotation:${group.pid}:${countsSignature(group)}`,
        stopEvent: (event) => event.type === 'mousedown' || event.type === 'click'
      })
    );
  }
  if (decorations.length === 0) return DecorationSet.empty;
  return DecorationSet.create(doc, decorations);
}

function annotationSignature(annotations: readonly AnnotationRef[] | undefined): string {
  return JSON.stringify(
    (annotations ?? []).map((ref) => {
      const anchor = ref.anchor;
      const anchorKey =
        anchor.type === 'paragraph'
          ? [anchor.pid, anchor.excerpt]
          : anchor.type === 'range'
            ? [anchor.offsetBase, anchor.start_pid ?? '', anchor.end_pid ?? '', anchor.start, anchor.end, anchor.quote ?? '']
            : ['chapter', anchor.excerpt ?? ''];
      return [ref.id, ref.kind, ref.state, ref.stale, ref.updated_at, ...anchorKey];
    })
  );
}

export interface AnnotationGutterContext {
  range?: DecorationRange | undefined;
  maxWidgets?: number | undefined;
}

interface GutterCacheKey {
  doc: Node;
  signature: string;
  from: number;
  to: number;
  maxWidgets: number | undefined;
}

/** 装饰源：缓存键包含文档、批注签名、视口区间与 widget 预算；未变化时直接复用 */
export class AnnotationGutterSource {
  private annotations: readonly AnnotationRef[] = [];
  private signature = annotationSignature(undefined);
  private key: GutterCacheKey | null = null;
  private cached: DecorationSet = DecorationSet.empty;

  constructor(private readonly onOpen?: (pid: string) => void) {}

  /** 返回是否真的发生变化；未变化时调用方无需 setProps */
  setAnnotations(annotations: readonly AnnotationRef[] | undefined): boolean {
    const signature = annotationSignature(annotations);
    if (signature === this.signature) return false;
    this.signature = signature;
    this.annotations = annotations ?? [];
    this.key = null;
    return true;
  }

  readonly decorations = (state: EditorState, context: AnnotationGutterContext = {}): DecorationSet => {
    const { from, to } = normalizeRange(state.doc, context.range);
    const key = this.key;
    if (
      key &&
      key.doc === state.doc &&
      key.signature === this.signature &&
      key.from === from &&
      key.to === to &&
      key.maxWidgets === context.maxWidgets
    ) {
      return this.cached;
    }
    this.cached = buildAnnotationGutter(state.doc, this.annotations, {
      range: { from, to },
      maxWidgets: context.maxWidgets,
      onOpen: this.onOpen
    });
    this.key = { doc: state.doc, signature: this.signature, from, to, maxWidgets: context.maxWidgets };
    return this.cached;
  };
}
