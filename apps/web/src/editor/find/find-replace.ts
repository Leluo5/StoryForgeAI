import type { EditorView } from 'prosemirror-view';
import { showUndoBar } from '../undo/undo-bar';
import {
  collectFindMatches,
  nextIndexAfterReplace,
  type FindMatch,
  type FindOptions
} from './find-model';

// ───────────────────────────── W1 · 5b 替换事务 ─────────────────────────────
// 口径（§3.4 / §5.5）：
//   - 所有正文写入必须是一次编辑器事务；替换全部也只产生一个可撤销步骤；
//   - 替换文本继承命中起点格式，不继承评论/批注/角色标记（这些不是 mark）；
//   - 替换只写正文，不产生额外保存请求之外的副作用。

export interface ReplaceInput {
  query: string;
  options: FindOptions;
  replacement: string;
}

export interface ReplaceCurrentResult {
  ok: boolean;
  replaced: number;
  /** 替换后建议停留的命中序号（用于自动跳到下一个） */
  nextIndex: number;
  message?: string;
}

export interface ReplaceAllResult {
  ok: boolean;
  replaced: number;
  message?: string;
}

function normalizeReplacement(value: string): string {
  return value.replace(/\r\n?/g, '\n').replace(/\n/g, ' ');
}

function freshMatches(view: EditorView, input: ReplaceInput): FindMatch[] {
  return collectFindMatches(view.state.doc, input.query, input.options).matches;
}

/** 替换当前命中：一次事务，成功后自动跳到下一个命中 */
export function replaceCurrent(view: EditorView, input: ReplaceInput, activeIndex: number): ReplaceCurrentResult {
  const matches = freshMatches(view, input);
  if (matches.length === 0) return { ok: false, replaced: 0, nextIndex: 0, message: '没有可替换的命中' };
  const index = activeIndex >= 0 && activeIndex < matches.length ? activeIndex : 0;
  const match = matches[index];
  if (!match) return { ok: false, replaced: 0, nextIndex: 0, message: '当前命中已失效' };
  const replacement = normalizeReplacement(input.replacement);
  const tr = view.state.tr.insertText(replacement, match.from, match.to);
  tr.scrollIntoView();
  view.dispatch(tr);
  const nextIndex = nextIndexAfterReplace(matches, match.from, match.to);
  return { ok: true, replaced: 1, nextIndex };
}

/** 全部替换：一次事务完成，并给出 5 秒撤销条（§3.4 / §5.5） */
export function replaceAll(view: EditorView, input: ReplaceInput): ReplaceAllResult {
  const result = collectFindMatches(view.state.doc, input.query, input.options);
  if (result.truncated) {
    return { ok: false, replaced: 0, message: '命中超过 1000 处，请缩小关键词后再全部替换' };
  }
  const matches = result.matches;
  if (matches.length === 0) return { ok: false, replaced: 0, message: '没有可替换的命中' };
  const replacement = normalizeReplacement(input.replacement);
  const before = view.state.doc;
  const tr = view.state.tr;
  // 从后往前替换：后面的位置不受前面替换影响，保证一次事务内位置正确
  for (let index = matches.length - 1; index >= 0; index -= 1) {
    const match = matches[index];
    if (!match) continue;
    tr.insertText(replacement, match.from, match.to);
  }
  const steps = tr.steps;
  view.dispatch(tr);
  // 替换全部是高风险写操作：给 5 秒撤销条，Ctrl+Z 同样有效
  showUndoBar(
    {
      label: `已替换 ${matches.length} 处`,
      before,
      after: view.state.doc,
      steps
    },
    5000
  );
  return { ok: true, replaced: matches.length };
}
