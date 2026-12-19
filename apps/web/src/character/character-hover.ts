import type { Node } from 'prosemirror-model';
import type { Character } from '@storyforge/contracts';
import type { CharacterTermIndex } from './character-name-index';

// W3 · 6c 悬停角色识别：在光标所在段落的纯文本里做最长名称/别名匹配。
// 只读、纯函数；不产生事务，不改变选区。

export interface CharacterHoverHit {
  character: Character;
  term: string;
  /** 命中在文档中的绝对位置 */
  from: number;
  to: number;
}

export function findCharacterAtPosition(
  doc: Node,
  pos: number,
  index: CharacterTermIndex
): CharacterHoverHit | undefined {
  if (index.terms.length === 0) return undefined;
  const clamped = Math.max(0, Math.min(pos, doc.content.size));
  const $pos = doc.resolve(clamped);
  let depth = $pos.depth;
  while (depth > 0 && !$pos.node(depth).isTextblock) depth -= 1;
  if (depth <= 0) return undefined;
  const block = $pos.node(depth);
  const blockStart = $pos.before(depth) + 1;
  const text = block.textContent;
  const lower = text.toLocaleLowerCase();
  const offset = Math.max(0, Math.min(clamped - blockStart, text.length));
  for (const entry of index.terms) {
    const key = entry.term.toLocaleLowerCase();
    if (!key) continue;
    let start = lower.indexOf(key);
    while (start >= 0) {
      const end = start + key.length;
      // 光标允许落在词内任意位置（含词尾）
      if (offset >= start && offset <= end) {
        return {
          character: entry.character,
          term: text.slice(start, end),
          from: blockStart + start,
          to: blockStart + end
        };
      }
      start = lower.indexOf(key, start + 1);
    }
  }
  return undefined;
}
