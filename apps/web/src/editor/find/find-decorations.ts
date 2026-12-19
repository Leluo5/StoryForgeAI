import { Decoration, DecorationSet } from 'prosemirror-view';
import type { Node } from 'prosemirror-model';
import './find.css';

// W1 · 5b 查找高亮：全部命中浅色、当前命中强调色。
// 只做 DOM 装饰，不写 doc、不产生事务；L3 / 关闭装饰时仍保留当前命中。

export const FIND_MATCH_CLASS = 'editor-find-match';
export const FIND_ACTIVE_CLASS = 'editor-find-match--active';

export interface FindRange {
  from: number;
  to: number;
}

/** 构造查找装饰；越界区间自动丢弃，避免装饰崩溃 */
export function buildFindDecorations(
  doc: Node,
  matches: readonly FindRange[],
  activeIndex: number,
  onlyActive: boolean
): DecorationSet {
  if (matches.length === 0) return DecorationSet.empty;
  const size = doc.content.size;
  const decorations: Decoration[] = [];
  matches.forEach((match, index) => {
    if (match.from < 0 || match.to > size || match.to <= match.from) return;
    const active = index === activeIndex;
    if (onlyActive && !active) return;
    decorations.push(
      Decoration.inline(match.from, match.to, {
        class: active ? `${FIND_MATCH_CLASS} ${FIND_ACTIVE_CLASS}` : FIND_MATCH_CLASS,
        ...(active ? { 'data-find-active': 'true' } : {})
      })
    );
  });
  return DecorationSet.create(doc, decorations);
}
