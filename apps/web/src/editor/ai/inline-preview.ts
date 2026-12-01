import type { Candidate } from '@storyforge/contracts';
import type { Node } from 'prosemirror-model';
import type { EditorState } from 'prosemirror-state';
import { Decoration, DecorationSet } from 'prosemirror-view';

// ───────────────────────────── AI 候选内联预览（T25） ─────────────────────────────
// 与 role-marks 同一约定：只做 DOM 装饰，不写入 state.doc、不 dispatch 任何 transaction。
// 因此预览天然满足 D22「预览不入 doc、导出/保存不含预览文本」，
// 也不需要保存链路感知它（保存只看 doc 的 canonicalizeContent）。

export const PREVIEW_CLASS = 'ai-candidate-preview';
export const PREVIEW_TEXT_CLASS = 'ai-candidate-text';
export const PREVIEW_ACTION_CLASS = 'ai-candidate-actions';

/**
 * 候选在正文中的定位。`position` 是采集瞬间的 ProseMirror 坐标（由命令层传入，
 * 与请求里的 base_version 对齐）；候选自带的 `from`/`to` 是服务端字符偏移，
 * 不用于定位（正文与偏移口径不同）。
 */
export interface CandidateAnchor {
  candidate: Candidate;
  /** 采集时选区在文档中的位置（快照，见细则 §1.3 C8） */
  position: ResolvedRange;
}

/** 候选区间定位结果 */
export interface ResolvedRange {
  from: number;
  to: number;
}

/** 操作条需要回调的动作（T26 actions + T25 多候选切换） */
export interface PreviewActions {
  accept(candidateId: string): void;
  reject(candidateId: string): void;
  regenerate(): void;
  /** 下一条候选（候选数 > 1 时展示；耗尽后循环由调用方决定） */
  next?: () => void;
}

// ───────────────────────────── 定位 ─────────────────────────────

/**
 * 把候选解析成文档区间。坐标越界（选区已被编辑/删除）时返回 null，
 * 调用方退回不显示——宁可不预览，也不把装饰误挂到别处。
 */
export function resolveCandidateRange(doc: Node, anchor: CandidateAnchor): ResolvedRange | null {
  const position = anchor.position;
  if (position && position.from >= 0 && position.to >= position.from && position.from <= doc.content.size) {
    return position;
  }
  return null;
}

// ───────────────────────────── 装饰构建 ─────────────────────────────

/**
 * 渲染单个候选预览块（操作条点击回调由 actions 注入）。
 * total > 1 且提供 next 时展示「下一条」（D16：候选切换不自动轮询、不发新请求）。
 */
export function createPreviewElement(
  anchor: CandidateAnchor,
  actions: PreviewActions,
  index: number,
  total = 1
): HTMLElement {
  const { candidate } = anchor;
  const wrap = document.createElement('div');
  wrap.className = PREVIEW_CLASS;
  wrap.dataset.candidateId = candidate.candidate_id;
  // 预览块不可编辑：避免点击操作条时被 contenteditable 当成光标移动
  wrap.setAttribute('contenteditable', 'false');

  const label = document.createElement('span');
  label.className = 'ai-candidate-label';
  label.textContent = `AI 候选 ${index + 1} · ${candidate.kind === 'insert' ? '插入' : '替换'}`;

  const text = document.createElement('p');
  text.className = PREVIEW_TEXT_CLASS;
  text.textContent = candidate.text;
  // 展示用 DOM，与 doc 无关：即使候选文本含 <script> 也只会作为文本渲染
  text.setAttribute('aria-label', `AI 生成内容：${candidate.text}`);

  const bar = document.createElement('div');
  bar.className = PREVIEW_ACTION_CLASS;
  bar.setAttribute('role', 'toolbar');
  bar.setAttribute('aria-label', `候选 ${index + 1} 操作`);
  const buttons = [
    { text: '接受', label: `接受候选 ${index + 1}`, onClick: () => actions.accept(candidate.candidate_id) },
    { text: '拒绝', label: `拒绝候选 ${index + 1}`, onClick: () => actions.reject(candidate.candidate_id) },
    ...(total > 1 && actions.next
      ? [{
          text: '下一条',
          label: `切换到下一条候选（共 ${total} 条）`,
          onClick: actions.next,
          // D16：已在最后一条时禁用，不循环、不发新请求
          disabled: index >= total - 1
        }]
      : []),
    { text: '再生成', label: '重新生成候选', onClick: actions.regenerate }
  ];
  for (const button of buttons) {
    const element = document.createElement('button');
    element.type = 'button';
    element.textContent = button.text;
    element.setAttribute('aria-label', button.label);
    if ('disabled' in button && button.disabled) element.disabled = true;
    element.addEventListener('click', button.onClick);
    bar.appendChild(element);
  }

  wrap.append(label, text, bar);
  return wrap;
}

/** 纯函数：为当前激活候选构建 DecorationSet；doc 不变则不重建（由 source 缓存） */
export function buildPreviewDecorations(
  doc: Node,
  anchor: CandidateAnchor | null,
  actions: PreviewActions,
  activeIndex: number,
  total = 1
): DecorationSet {
  if (!anchor) return DecorationSet.empty;
  const range = resolveCandidateRange(doc, anchor);
  if (!range) return DecorationSet.empty;

  const decorations: Decoration[] = [];
  // 被替换区间的弱化提示：用 inline 而非 node —— 区间端点常落在文本中间，
  // Decoration.node 只接受节点边界，会直接抛断言
  if (anchor.candidate.kind === 'replace' && range.to > range.from) {
    decorations.push(
      Decoration.inline(range.from, range.to, { class: 'ai-candidate-target', key: `ai-target:${anchor.candidate.candidate_id}` })
    );
  }
  // 候选块落在选区起始位置之前（side: -1），不进入文档结构
  decorations.push(
    Decoration.widget(
      range.from,
      () => createPreviewElement(anchor, actions, activeIndex, total),
      { key: `ai-preview:${anchor.candidate.candidate_id}:${activeIndex}:${total}`, side: -1 }
    )
  );

  return DecorationSet.create(doc, decorations);
}

// ───────────────────────────── 装饰源 ─────────────────────────────

function anchorSignature(anchor: CandidateAnchor | null, activeIndex: number, total: number): string {
  if (!anchor) return 'empty';
  const { candidate } = anchor;
  return JSON.stringify([
    candidate.candidate_id, candidate.index, candidate.kind, candidate.text, candidate.from, candidate.to, activeIndex, total
  ]);
}

/** 装饰源：候选或激活下标变化时才重建；文档变化时按新 doc 重算。不产生 transaction。 */
export class PreviewDecorationSource {
  private anchor: CandidateAnchor | null = null;
  private activeIndex = 0;
  private total = 1;
  private actions: PreviewActions;
  private signature = anchorSignature(null, 0, 1);
  private doc: Node | null = null;
  private cached: DecorationSet = DecorationSet.empty;

  constructor(actions: PreviewActions) {
    this.actions = actions;
  }

  /** 返回是否真的发生了变化；未变化时调用方无需 setProps */
  setAnchor(anchor: CandidateAnchor | null, activeIndex: number, total = 1): boolean {
    const signature = anchorSignature(anchor, activeIndex, total);
    if (signature === this.signature) return false;
    this.signature = signature;
    this.anchor = anchor;
    this.activeIndex = activeIndex;
    this.total = total;
    this.doc = null;
    return true;
  }

  setActions(actions: PreviewActions): void {
    if (this.actions === actions) return;
    this.actions = actions;
    this.doc = null;
  }

  readonly decorations = (state: EditorState): DecorationSet => {
    if (this.doc === state.doc) return this.cached;
    this.doc = state.doc;
    this.cached = buildPreviewDecorations(state.doc, this.anchor, this.actions, this.activeIndex, this.total);
    return this.cached;
  };
}