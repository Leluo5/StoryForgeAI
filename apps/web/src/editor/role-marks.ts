import type { Node } from 'prosemirror-model';
import type { EditorState } from 'prosemirror-state';
import { Decoration, DecorationSet } from 'prosemirror-view';
import { DECORATION_CONFIG } from './decorations/config';

// 角色归档标记：只做 DOM 装饰，不写入 editor.state.doc，因此不产生事务、不参与保存。
export interface RoleMark {
  pid: string;
  label: string;
  /** 对应段落锚点 id：Markdown 等价路径「剔除」时回传（装饰层不使用） */
  anchorId?: string;
}

export interface ChapterRoleMarkNotice {
  label: string;
}

export const ROLE_MARK_CLASS = 'role-archived-mark';
export const ROLE_MARK_LABEL_CLASS = 'role-archived-label';
/** 超出单帧 widget 上限后的降级样式：只保留段落底纹，不渲染浮动标签 */
export const ROLE_MARK_INLINE_CLASS = 'role-archived-inline';

export interface RoleDecorationRange {
  from: number;
  to: number;
}

export interface BuildRoleDecorationOptions {
  /** 视口 ± buffer 的文档区间；缺省为全文档 */
  range?: RoleDecorationRange;
  /** 单帧 widget 上限；缺省取 DECORATION_CONFIG */
  maxWidgets?: number;
  /** 跳转目标 pid：不受视口与上限限制，始终渲染 widget */
  forcedPid?: string | null;
}

// 与 packages/editor-schema 的 pid.ts 保持一致：只有段落与标题承载块级 pid。
const PID_BLOCK_TYPES = new Set(['paragraph', 'heading']);

export function marksSignature(marks: readonly RoleMark[] | undefined): string {
  return JSON.stringify((marks ?? []).map((mark) => [mark.pid, mark.label]));
}

function createRoleMarkLabel(mark: RoleMark): HTMLElement {
  const label = document.createElement('span');
  label.className = ROLE_MARK_LABEL_CLASS;
  label.dataset.roleMark = mark.pid;
  label.setAttribute('aria-label', mark.label);
  label.textContent = mark.label;
  return label;
}

interface RoleMarkHit {
  mark: RoleMark;
  position: number;
  size: number;
}

function normalizeRange(doc: Node, range: RoleDecorationRange | undefined): RoleDecorationRange {
  const size = doc.content.size;
  if (!range) return { from: 0, to: size };
  const from = Math.min(Math.max(0, range.from), size);
  const to = Math.min(Math.max(from, range.to), size);
  return { from, to };
}

function normalizeBudget(maxWidgets: number | undefined): number {
  if (maxWidgets === undefined || !Number.isFinite(maxWidgets)) {
    return DECORATION_CONFIG.maxWidgetsPerFrame;
  }
  return Math.max(0, Math.floor(maxWidgets));
}

// 纯函数：只在视口区间内按 pid 解析位置，产出节点装饰（class）与起始位置标签（widget）。
// 超过 widget 上限的条目降级为仅段落底纹；forcedPid 不受视口与上限限制。
// 不修改 doc，也不创建 transaction。
export function buildRoleDecorations(
  doc: Node,
  marks: readonly RoleMark[] | undefined,
  options: BuildRoleDecorationOptions = {}
): DecorationSet {
  if (!marks || marks.length === 0) return DecorationSet.empty;

  const byPid = new Map<string, RoleMark>();
  for (const mark of marks) if (!byPid.has(mark.pid)) byPid.set(mark.pid, mark);
  if (byPid.size === 0) return DecorationSet.empty;

  const { from, to } = normalizeRange(doc, options.range);
  const budget = normalizeBudget(options.maxWidgets);
  const forcedPid = options.forcedPid ?? null;
  const hits: RoleMarkHit[] = [];

  doc.nodesBetween(from, to, (node, position) => {
    if (!PID_BLOCK_TYPES.has(node.type.name)) return true;
    const pid = node.attrs.pid as unknown;
    if (typeof pid !== 'string') return true;
    const mark = byPid.get(pid);
    if (!mark) return true;
    hits.push({ mark, position, size: node.nodeSize });
    return true;
  });

  // 跳转目标可能在视口外：单独定位一次并放到最前，确保优先拿到 widget
  if (forcedPid && !hits.some((hit) => hit.mark.pid === forcedPid)) {
    const mark = byPid.get(forcedPid);
    if (mark) {
      let located: RoleMarkHit | null = null;
      doc.descendants((node, position) => {
        if (located) return false;
        if (!PID_BLOCK_TYPES.has(node.type.name)) return true;
        if (node.attrs.pid !== forcedPid) return true;
        located = { mark, position, size: node.nodeSize };
        return false;
      });
      if (located) hits.unshift(located);
    }
  }

  if (hits.length === 0) return DecorationSet.empty;

  const decorations: Decoration[] = [];
  let widgets = 0;
  for (const hit of hits) {
    const forced = hit.mark.pid === forcedPid;
    const hasWidget = forced || widgets < budget;
    if (hasWidget) widgets += 1;
    decorations.push(
      Decoration.node(
        hit.position,
        hit.position + hit.size,
        { class: hasWidget ? ROLE_MARK_CLASS : `${ROLE_MARK_CLASS} ${ROLE_MARK_INLINE_CLASS}` },
        // 供测试与后续降级统计识别「仅底纹、无 widget」
        { inlineFallback: !hasWidget }
      )
    );
    if (hasWidget) {
      decorations.push(
        Decoration.widget(hit.position + 1, () => createRoleMarkLabel(hit.mark), {
          side: -1,
          // key 含 label：文案变化时重建 widget，避免复用旧 DOM；pid 相同且 label 不变时保持稳定。
          key: `role-mark:${hit.mark.pid}:${hit.mark.label}`
        })
      );
    }
  }

  return DecorationSet.create(doc, decorations);
}

export interface RoleDecorationContext {
  range?: RoleDecorationRange;
  maxWidgets?: number;
  forcedPid?: string | null;
}

interface RoleDecorationCacheKey {
  doc: Node;
  signature: string;
  from: number;
  to: number;
  maxWidgets: number;
  forcedPid: string | null;
}

// 装饰源：缓存键包含文档、marks 签名、视口区间、widget 上限与跳转目标。
// 通过 view.setProps({ decorations }) 触发展示，不 dispatch 任何 transaction。
export class RoleDecorationSource {
  private marks: readonly RoleMark[] = [];
  private signature = marksSignature(undefined);
  private key: RoleDecorationCacheKey | null = null;
  private cached: DecorationSet = DecorationSet.empty;

  // 返回是否真的发生变化；未变化时调用方无需 setProps。
  setMarks(marks: readonly RoleMark[] | undefined): boolean {
    const signature = marksSignature(marks);
    if (signature === this.signature) return false;
    this.signature = signature;
    this.marks = marks ?? [];
    this.key = null;
    return true;
  }

  readonly decorations = (state: EditorState, context: RoleDecorationContext = {}): DecorationSet => {
    const { from, to } = normalizeRange(state.doc, context.range);
    const maxWidgets = normalizeBudget(context.maxWidgets);
    const forcedPid = context.forcedPid ?? null;
    const key = this.key;

    if (
      key &&
      key.doc === state.doc &&
      key.signature === this.signature &&
      key.from === from &&
      key.to === to &&
      key.maxWidgets === maxWidgets &&
      key.forcedPid === forcedPid
    ) {
      return this.cached;
    }

    this.cached = buildRoleDecorations(state.doc, this.marks, {
      range: { from, to },
      maxWidgets,
      forcedPid
    });
    this.key = { doc: state.doc, signature: this.signature, from, to, maxWidgets, forcedPid };
    return this.cached;
  };
}
