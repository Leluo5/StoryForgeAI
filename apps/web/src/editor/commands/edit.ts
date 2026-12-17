import { Fragment } from 'prosemirror-model';
import type { Node } from 'prosemirror-model';
import type { EditorView } from 'prosemirror-view';
import type { Step, Transform } from 'prosemirror-transform';
import type { Transaction } from 'prosemirror-state';
import { schema } from '@storyforge/editor-schema';
import { isRecommendedCommand } from '../selection/recommendations';
import type {
  CommandAvailability,
  EditorCommand,
  EditorCommandContext,
  EditorCommandHost,
  SelectionSnapshot,
} from '../types';
import type { UndoToken } from '../undo/undo-bar';

// ───────────────────────────── 编辑组命令（T10） ─────────────────────────────
// 真源：M-Ed-1 交互细则 §3.7 逐项动作（剪切/复制/粘贴/加粗/斜体/清除格式）+ §3.5 禁用矩阵。
//
// 职责边界（与 T09 注释组一致）：
// - 命令层不 import React / 不直接访问 navigator；剪贴板经 host.clipboard 注入（§3.7 原生剪贴板）。
// - 加粗/斜体按 schema 能力禁用（§3.7「Schema 不允许时禁用」，C7 禁用优于报错）。
// - 粘贴在快照位置插入（C8 快照一致）；分片事务见 §3.7「超大粘贴 > 100KB 显示进度，不阻塞输入」。

/**
 * 禁用矩阵（DoD D03 + §3.5 + §3.7）：只读（优先级 1）/ 冲突与恢复中（优先级 2）。
 * 粘贴不要求选区（§3.7 在快照位置粘贴），因此不按 selectionPresence 禁用。
 */
export function editAvailability(ctx: EditorCommandContext): CommandAvailability {
  if (ctx.readonly) return { available: false, reason: '当前标签只读' };
  if (ctx.saveState === 'conflict' || ctx.saveState === 'recovering') {
    return { available: false, reason: '先解决冲突' };
  }
  return { available: true };
}

/** schema 是否支持该标记（加粗=strong、斜体=em）：不支持时按 C7 禁用而非报错 */
export function schemaSupportsMark(markName: 'strong' | 'em'): boolean {
  return schema.marks[markName] !== undefined;
}

/** 单片最大字符数：分片事务上限（避免一次 dispatch 巨型 doc 造成卡顿） */
export const PASTE_CHUNK_SIZE = 1000;

/** 快照坐标钳制到当前文档范围（快照与文档不一致时不越界 dispatch，避免 RangeError） */
export function clampRange(from: number, to: number, docSize: number): { from: number; to: number } {
  const safeFrom = Math.min(Math.max(0, from), docSize);
  const safeTo = Math.min(Math.max(safeFrom, to), docSize);
  return { from: safeFrom, to: safeTo };
}

/**
 * 分片切分（§3.7 超大粘贴不阻塞输入）：优先在换行处断开，超长段按 chunkSize 硬切。
 * 纯函数，便于单测；空文本返回空数组。
 */
export function chunkInsertText(text: string, chunkSize: number = PASTE_CHUNK_SIZE): string[] {
  if (!text) return [];
  if (text.length <= chunkSize) return [text];
  const chunks: string[] = [];
  let rest = text;
  while (rest.length > 0) {
    if (rest.length <= chunkSize) {
      chunks.push(rest);
      break;
    }
    const window = rest.slice(0, chunkSize);
    const lastBreak = window.lastIndexOf('\n');
    const cut = lastBreak > chunkSize / 2 ? lastBreak + 1 : chunkSize;
    chunks.push(rest.slice(0, cut));
    rest = rest.slice(cut);
  }
  return chunks;
}

/**
 * 在快照位置插入纯文本（首片替换选区，后续片追加），逐行插入、行间 split 出新段落。
 * 块级 fragment 插到段落内部会被内容表达式丢弃，因此统一走内联 text 事务。
 * 返回结束坐标，供下一片推进光标。
 */
function insertPlainText(tr: Transform, from: number, replaceTo: number, text: string): number {
  const lines = text.split('\n');
  let cursor = from;
  for (let i = 0; i < lines.length; i += 1) {
    if (i > 0) {
      tr.split(cursor);
      cursor += 1;
    }
    const line = lines[i] ?? '';
    tr.replaceWith(cursor, i === 0 ? replaceTo : cursor, Fragment.from(line ? schema.text(line) : null));
    cursor += line.length;
  }
  return cursor;
}

/** 解析快照范围到当前文档（越界钳制）：菜单动作一律基于快照（C8），但事务坐标需落在文档内 */
function rangeInDoc(view: { state: { doc: { content: { size: number } } } }, snapshot: SelectionSnapshot): { from: number; to: number } {
  return clampRange(snapshot.from, snapshot.to, view.state.doc.content.size);
}

/** 提交事务：运行时 view.state.tr 是 Transaction（Transform 子类），类型声明分离，故断言 */
function dispatchTr(view: EditorView, tr: Transform): void {
  view.dispatch(tr as unknown as Transaction);
}

/** 剪切 / 复制执行体：写剪贴板；剪切追加移除选区事务（§3.7 无 Toast，失败提示） */
async function runCopy(ctx: EditorCommandContext, host: EditorCommandHost, cut: boolean): Promise<boolean> {
  const { snapshot } = ctx;
  try {
    await host.clipboard.writeText(snapshot.text);
    if (cut) {
      const { from, to } = rangeInDoc(host.view, snapshot);
      if (to > from) {
        const before = host.view.state.doc;
        const tr = host.view.state.tr.delete(from, to);
        dispatchTr(host.view, tr);
        // T31 撤销条（§3.13 + D26 + TC-ED-MENU-10）：dispatch 后以应用后文档作为快照
        if (tr.steps.length > 0) {
          host.showUndoBar?.(makeUndoToken('撤销剪切', before, tr.steps, host.view.state.doc));
        }
      }
    }
    return true;
  } catch (cause) {
    host.showToast(cause instanceof Error ? cause.message : '复制失败', { durationMs: 0 });
    return true;
  }
}

/** 粘贴执行体：在快照位置插入，超长文本分片事务并回报进度（§3.7） */
async function runPaste(ctx: EditorCommandContext, host: EditorCommandHost): Promise<boolean> {
  const { snapshot } = ctx;
  try {
    const text = await host.clipboard.readText();
    if (!text) return true;
    const { from, to } = rangeInDoc(host.view, snapshot);
    const chunks = chunkInsertText(text);
    const before = host.view.state.doc;
    const allSteps: Step[] = [];
    let cursor = from;
    for (let i = 0; i < chunks.length; i += 1) {
      const tr = host.view.state.tr;
      // 首片替换选区（粘贴覆盖选中内容），其余片纯插入
      cursor = insertPlainText(tr, cursor, i === 0 ? to : from, chunks[i] ?? '');
      for (const step of tr.steps) allSteps.push(step);
      dispatchTr(host.view, tr);
      host.onPasteProgress?.(i + 1, chunks.length);
    }
    // T31：多片粘贴视为一次动作，撤销还原整体（before→最终文档）
    if (allSteps.length > 0) {
      host.showUndoBar?.(makeUndoToken('撤销粘贴', before, allSteps, host.view.state.doc));
    }
    return true;
  } catch (cause) {
    host.showToast(cause instanceof Error ? cause.message : '粘贴失败', { durationMs: 0 });
    return true;
  }
}

/**
 * T31：构造 UndoToken。
 * - label：撤销动作标签
 * - before：应用前文档（还原目标）
 * - steps：已应用事务步骤
 * - after：应用后文档（当前文档快照，用于期间改动判定）
 */
function makeUndoToken(label: string, before: Node, steps: readonly Step[], after: Node): UndoToken {
  return { label, before, after, steps };
}

/** 在快照范围上应用标记事务（加粗/斜体/清除格式共用）；越界或空范围不做事务 */
function applyMarkRange(
  ctx: EditorCommandContext,
  host: EditorCommandHost,
  label: string,
  apply: (tr: Transform, from: number, to: number) => Transform
): boolean {
  const { from, to } = rangeInDoc(host.view, ctx.snapshot);
  if (to <= from) return true;
  const before = host.view.state.doc;
  const tr = apply(host.view.state.tr, from, to);
  // 运行时 view.state.tr 是 Transaction（Transform 子类）；类型声明分离，此处断言
  dispatchTr(host.view, tr);
  // T31：仅当实际产生步骤（标记确实生效）才弹撤销条；空事务不产生 token
  if (tr.steps.length > 0) {
    host.showUndoBar?.(makeUndoToken(label, before, tr.steps, host.view.state.doc));
  }
  return true;
}

/** W22 语义推荐动作可用性：只在跨段命中时插入（未命中整项隐藏），其余沿用编辑组禁用矩阵 */
function recommendedEditAvailability(id: 'edit.splitParagraph' | 'edit.mergeParagraphs') {
  return (ctx: EditorCommandContext): CommandAvailability =>
    isRecommendedCommand(ctx, id) ? editAvailability(ctx) : { available: false, hidden: true };
}

/** 选区首尾所在顶层块的范围（跨段合并用）；不在块内时返回 null */
function selectionBlockRange(
  view: EditorView,
  from: number,
  to: number
): { start: number; end: number } | null {
  try {
    const doc = view.state.doc;
    const size = doc.content.size;
    const $from = doc.resolve(Math.max(0, Math.min(from, size)));
    const $to = doc.resolve(Math.max($from.pos, Math.min(to, size)));
    if ($from.depth < 1) return null;
    const start = $from.before(1);
    const end = $to.depth >= 1 ? $to.after(1) : $to.pos;
    return end > start ? { start, end } : null;
  } catch {
    return null;
  }
}

/** W22 拆分段落（本地非 AI 局部替换，耗时短）：在选区起点把当前块一分为二 */
function runSplitParagraph(ctx: EditorCommandContext, host: EditorCommandHost): boolean {
  const { from } = rangeInDoc(host.view, ctx.snapshot);
  const $from = host.view.state.doc.resolve(Math.min(from, host.view.state.doc.content.size));
  if ($from.depth < 1 || !$from.parent.isTextblock) {
    host.showToast('光标不在段落内，无法拆分', { durationMs: 2000 });
    return true;
  }
  const before = host.view.state.doc;
  const tr = host.view.state.tr.split(from);
  if (tr.steps.length === 0) return true;
  dispatchTr(host.view, tr);
  host.showUndoBar?.(makeUndoToken('撤销拆分段落', before, tr.steps, host.view.state.doc));
  return true;
}

/** W22 合并段落（本地非 AI 局部替换，耗时短）：把选区覆盖的多个文本块合成一段 */
function runMergeParagraphs(ctx: EditorCommandContext, host: EditorCommandHost): boolean {
  const { from, to } = rangeInDoc(host.view, ctx.snapshot);
  const range = selectionBlockRange(host.view, from, to);
  if (!range) {
    host.showToast('请选择至少两段', { durationMs: 2000 });
    return true;
  }
  const texts: string[] = [];
  host.view.state.doc.nodesBetween(range.start, range.end, (node) => {
    if (node.isTextblock) {
      texts.push(node.textContent);
      return false;
    }
    return true;
  });
  if (texts.length < 2) {
    host.showToast('请选择至少两段', { durationMs: 2000 });
    return true;
  }
  const paragraph = schema.nodes.paragraph?.create(
    null,
    texts.join('') ? schema.text(texts.join('')) : undefined
  );
  if (!paragraph) return true;
  const before = host.view.state.doc;
  const tr = host.view.state.tr.replaceWith(range.start, range.end, paragraph);
  if (tr.steps.length === 0) return true;
  dispatchTr(host.view, tr);
  host.showUndoBar?.(makeUndoToken('撤销合并段落', before, tr.steps, host.view.state.doc));
  return true;
}

/** 创建编辑组命令（edit.cut / copy / paste / bold / italic / clearFormat） */
export function createEditCommands(): EditorCommand[] {  return [
    {
      id: 'edit.cut',
      label: '剪切',
      shortcut: 'Ctrl+X',
      group: 'edit',
      when: editAvailability,
      run: (ctx) => {
        if (!ctx.host) return true;
        return runCopy(ctx, ctx.host, true);
      },
    },
    {
      id: 'edit.copy',
      label: '复制',
      shortcut: 'Ctrl+C',
      group: 'edit',
      when: editAvailability,
      run: (ctx) => {
        if (!ctx.host) return true;
        return runCopy(ctx, ctx.host, false);
      },
    },
    {
      id: 'edit.paste',
      label: '粘贴',
      shortcut: 'Ctrl+V',
      group: 'edit',
      when: editAvailability,
      run: (ctx) => {
        if (!ctx.host) return true;
        return runPaste(ctx, ctx.host);
      },
    },
    {
      id: 'edit.bold',
      label: '加粗',
      shortcut: 'Ctrl+B',
      group: 'edit',
      when: (ctx) => {
        const base = editAvailability(ctx);
        if (!base.available) return base;
        // §3.7：Schema 不允许时禁用（C7 禁用优于报错）
        if (!schemaSupportsMark('strong')) return { available: false, reason: '当前格式不支持加粗' };
        return base;
      },
      run: (ctx) => {
        if (!ctx.host || !schemaSupportsMark('strong')) return true;
        return applyMarkRange(ctx, ctx.host, '撤销加粗', (tr, from, to) => tr.addMark(from, to, schema.mark('strong')));
      },
    },
    {
      id: 'edit.italic',
      label: '斜体',
      shortcut: 'Ctrl+I',
      group: 'edit',
      when: (ctx) => {
        const base = editAvailability(ctx);
        if (!base.available) return base;
        if (!schemaSupportsMark('em')) return { available: false, reason: '当前格式不支持斜体' };
        return base;
      },
      run: (ctx) => {
        if (!ctx.host || !schemaSupportsMark('em')) return true;
        return applyMarkRange(ctx, ctx.host, '撤销斜体', (tr, from, to) => tr.addMark(from, to, schema.mark('em')));
      },
    },
    {
      id: 'edit.clearFormat',
      label: '清除格式',
      group: 'edit',
      when: editAvailability,
      run: (ctx) => {
        if (!ctx.host) return true;
        // §3.7：同范围 unsetAllMarks（removeMark 覆盖 schema 全部标记）
        return applyMarkRange(ctx, ctx.host, '撤销清除格式', (tr, from, to) => tr.removeMark(from, to));
      },
    },
    // ── W22 跨段推荐动作（编辑组，本地非 AI 局部替换 = 耗时短） ──
    {
      id: 'edit.splitParagraph',
      label: '拆分段落',
      group: 'edit',
      cost: 'short',
      recommended: true,
      when: recommendedEditAvailability('edit.splitParagraph'),
      run: (ctx) => {
        if (!ctx.host) return true;
        return runSplitParagraph(ctx, ctx.host);
      },
    },
    {
      id: 'edit.mergeParagraphs',
      label: '合并段落',
      group: 'edit',
      cost: 'short',
      recommended: true,
      when: recommendedEditAvailability('edit.mergeParagraphs'),
      run: (ctx) => {
        if (!ctx.host) return true;
        return runMergeParagraphs(ctx, ctx.host);
      },
    },
  ];
}

/** 默认命令实例（注册表组装用；host 由 buildCommandContext 在菜单打开时注入） */
export const editCommands: readonly EditorCommand[] = createEditCommands();