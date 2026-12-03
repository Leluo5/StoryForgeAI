// 评论锚点内联装饰（M-Ed-3 T05）。
// 把「已挂载（anchor_status=attached）且未解决（status=open/reopened）」的评论选区，
// 在视口 ± buffer 内渲染为内联底纹标记；点击标记打开评论面板。
// 与 role-marks 一致：只做 DOM 装饰，不写入 editor.state.doc，因此不产生事务、不参与保存。
import type { Comment } from '@storyforge/contracts';
import type { Node } from 'prosemirror-model';
import type { EditorState } from 'prosemirror-state';
import { Decoration, DecorationSet } from 'prosemirror-view';
import type { DecorationTier } from './tier';
import type { RoleDecorationRange } from '../role-marks';

export const COMMENT_ANCHOR_CLASS = 'comment-anchor-mark';
/** 内联装饰上承载评论 id 的属性名（点击命中后传给 CommentPanel / 深链） */
export const COMMENT_ANCHOR_DATA_ATTR = 'data-comment-id';
/** 仅 L0–L2 渲染内联装饰；L3（手动性能模式）隐藏全部正文装饰，评论仍可从面板访问 */
export const HIDDEN_TIER: DecorationTier = 'L3';

function commentSignature(comments: readonly Comment[] | undefined): string {
  return JSON.stringify(
    (comments ?? []).map((comment) => [comment.id, comment.anchor.start, comment.anchor.end, comment.status, comment.anchor_status])
  );
}

function normalizeRange(doc: Node, range: RoleDecorationRange | undefined): RoleDecorationRange {
  const size = doc.content.size;
  if (!range) return { from: 0, to: size };
  const from = Math.min(Math.max(0, range.from), size);
  const to = Math.min(Math.max(from, range.to), size);
  return { from, to };
}

// 二分定位视口起点：anchor.start 升序排列的评论数组中，找到第一个 anchor.end > from 的下标。
// 视口内的评论通常远少于全章评论，线性扫描会随着章节变长而放大构建成本，故用二分替代。
function lowerBoundByEnd(entries: readonly { anchor: { end: number } }[], from: number): number {
  let lo = 0;
  let hi = entries.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    const entry = entries[mid];
    if (entry && entry.anchor.end <= from) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

export interface BuildCommentDecorationOptions {
  /** 视口 ± buffer 的文档区间；缺省为全文档 */
  range?: RoleDecorationRange;
  /** 当前降级档位；L3 时不渲染任何内联装饰 */
  tier?: DecorationTier;
}

// 纯函数：只渲染「已挂载 + 未解决 + 与视口相交」的评论为内联装饰。
// 不修改 doc，也不创建 transaction。
export function buildCommentDecorations(
  doc: Node,
  comments: readonly Comment[] | undefined,
  options: BuildCommentDecorationOptions = {}
): DecorationSet {
  if (!comments || comments.length === 0) return DecorationSet.empty;
  if (options.tier === HIDDEN_TIER) return DecorationSet.empty;

  const size = doc.content.size;
  const { from, to } = normalizeRange(doc, options.range);
  // 只收集有效锚点：已挂载、未解决、选区非空、锚点起点在文档范围内。
  const candidates = comments
    .filter(
      (comment) =>
        comment.anchor_status === 'attached' &&
        (comment.status === 'open' || comment.status === 'reopened') &&
        comment.anchor.start < comment.anchor.end &&
        comment.anchor.start >= 0 &&
        comment.anchor.start < size
    )
    .sort((a, b) => a.anchor.start - b.anchor.start || a.anchor.end - b.anchor.end);

  if (candidates.length === 0) return DecorationSet.empty;

  const decorations: Decoration[] = [];
  for (let index = lowerBoundByEnd(candidates, from); index < candidates.length; index += 1) {
    const comment = candidates[index];
    // 锚点起点超过视口终点即之后都不相交（已按起点升序）
    if (!comment || comment.anchor.start >= to) break;
    // 终点越界按文档长度截断；起点已在 normalizeRange 中保证 < size。
    const start = Math.max(0, comment.anchor.start);
    const end = Math.min(size, comment.anchor.end);
    if (start >= end) continue;
    decorations.push(
      Decoration.inline(start, end, {
        class: COMMENT_ANCHOR_CLASS,
        [COMMENT_ANCHOR_DATA_ATTR]: comment.id
      })
    );
  }

  if (decorations.length === 0) return DecorationSet.empty;
  return DecorationSet.create(doc, decorations);
}

export interface CommentDecorationContext {
  range?: RoleDecorationRange;
  tier?: DecorationTier;
}

interface CommentDecorationCacheKey {
  doc: Node;
  signature: string;
  from: number;
  to: number;
  tier: DecorationTier;
}

// 装饰源：缓存键包含文档、评论签名、视口区间与降级档位。
// 通过 view.setProps({ decorations }) 触发展示，不 dispatch 任何 transaction。
export class CommentDecorationSource {
  private comments: readonly Comment[] = [];
  private signature = commentSignature(undefined);
  private key: CommentDecorationCacheKey | null = null;
  private cached: DecorationSet = DecorationSet.empty;

  // 返回是否真的发生变化；未变化时调用方无需 setProps。
  setComments(comments: readonly Comment[] | undefined): boolean {
    const signature = commentSignature(comments);
    if (signature === this.signature) return false;
    this.signature = signature;
    this.comments = comments ?? [];
    this.key = null;
    return true;
  }

  readonly decorations = (state: EditorState, context: CommentDecorationContext = {}): DecorationSet => {
    const { from, to } = normalizeRange(state.doc, context.range);
    const tier = context.tier ?? 'L0';
    const key = this.key;

    if (
      key &&
      key.doc === state.doc &&
      key.signature === this.signature &&
      key.from === from &&
      key.to === to &&
      key.tier === tier
    ) {
      return this.cached;
    }

    this.cached = buildCommentDecorations(state.doc, this.comments, {
      range: { from, to },
      tier
    });
    this.key = { doc: state.doc, signature: this.signature, from, to, tier };
    return this.cached;
  };
}
