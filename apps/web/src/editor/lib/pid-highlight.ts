import type { Node } from 'prosemirror-model';
import { Decoration, DecorationSet } from 'prosemirror-view';

// 正文锚点定位高亮（T15 / D18）：从关联段落跳回正文时，按 pid 高亮对应块。
// 只做 DOM 装饰，不修改 doc、不产生 transaction。

export const PID_HIGHLIGHT_CLASS = 'editor-pid-highlight';
const PID_BLOCK_TYPES = new Set(['paragraph', 'heading']);

export function buildPidHighlight(doc: Node, pid: string | null | undefined): DecorationSet {
  if (!pid) return DecorationSet.empty;
  const decorations: Decoration[] = [];
  doc.descendants((node, position) => {
    if (!PID_BLOCK_TYPES.has(node.type.name)) return true;
    if (node.attrs.pid !== pid) return true;
    decorations.push(Decoration.node(position, position + node.nodeSize, { class: PID_HIGHLIGHT_CLASS }));
    // pid 唯一，命中后无需继续下钻
    return false;
  });
  return decorations.length === 0 ? DecorationSet.empty : DecorationSet.create(doc, decorations);
}
