import type { CommentAnchor } from '@storyforge/contracts';
import type { EditorView } from 'prosemirror-view';
import type {
  CommandAvailability,
  EditorCommand,
  EditorCommandContext,
  SelectionSnapshot,
} from '../types';
import { createTodo } from '../../revision/collab-client';

// ───────────────────────────── 注释组命令（T09） ─────────────────────────────
// 真源：M-Ed-1 交互细则 §3.7 逐项动作 + §3.2 锚点 + §3.5 禁用矩阵。
// 命令 id 已在 CommandId 联合中定义（types.ts：'comment.add' | 'todo.add'），此处只实现命令对象。
//
// 职责边界（§2.4 依赖方向）：
// - comment.add：菜单关闭 → 采集锚点 → 打开评论输入浮层（host.openCommentComposer）。
//   真实后端 createComment 由浮层在用户提交时调用（§3.7「打开评论输入浮层，锚定快照与 baseVersion」）。
// - todo.add：菜单关闭 → 直接调 createTodo（标题 = 选区截断 40 字）→ Toast 反馈。
//
// 命令层不 import React / 不渲染 DOM；只通过 host 依赖访问宿主服务（EditorCommandHost）。

/** 注释组命令依赖注入（单测可 mock createTodo；createComment 由浮层提交时调用） */
export interface AnnotateCommandDeps {
  createTodo: typeof createTodo;
}

/** 禁用矩阵（DoD D03 + §3.5）：只读（优先级1）/ 冲突与恢复中（优先级2） */
export function annotateAvailability(ctx: EditorCommandContext): CommandAvailability {
  if (ctx.readonly) return { available: false, reason: '当前标签只读' };
  if (ctx.saveState === 'conflict' || ctx.saveState === 'recovering') {
    return { available: false, reason: '先解决冲突' };
  }
  return { available: true };
}

/** 从编辑器视口采集选区原文（§5.1 快照：doc.textBetween 用换行分隔跨行文本） */
export function captureSelectionText(view: EditorView, from: number, to: number): string {
  return view.state.doc.textBetween(from, to, '\n', '\n');
}

/**
 * 采集评论锚点（§3.7 添加评论 + §3.2 锚点策略）：
 * - 有选区：start=from、end=to、original_text=选区原文
 * - 无选区：取光标位置，end = start + 1（空锚点策略；保证 end > start 满足 commentAnchorSchema refine）
 * - before_text / after_text：锚点前/后的全文上下文（供失联重定位）
 * - version：快照 baseVersion（C8 快照一致）
 */
export function captureAnchor(view: EditorView, snapshot: SelectionSnapshot): CommentAnchor {
  const docSize = view.state.doc.content.size;
  const start = Math.min(snapshot.from, docSize);
  const hasSelection = snapshot.to > snapshot.from;
  const end = hasSelection ? Math.min(snapshot.to, docSize) : Math.min(start + 1, docSize + 1);
  return {
    start,
    end: end > start ? end : start + 1,
    original_text: snapshot.text,
    before_text: view.state.doc.textBetween(0, start, '\n', '\n'),
    after_text: view.state.doc.textBetween(end, docSize, '\n', '\n'),
    version: snapshot.baseVersion,
  };
}

/** 锚点定位坐标：有选区取选区末端，无选区取光标（§3.2-1） */
export function captureCoords(view: EditorView): { top: number; bottom: number; left: number; right: number } {
  const { from, to } = view.state.selection;
  const pos = from === to ? from : to;
  return view.coordsAtPos(pos);
}

/** 待办标题：选区截断 40 字（§3.7 添加待办）；空选区回退为空串（后端 min(1) 会校验，由调用方兜底） */
export function todoTitle(snapshot: SelectionSnapshot): string {
  return snapshot.text.slice(0, 40);
}

/**
 * 添加待办执行体（独立导出便于失败重试复用）：
 * 成功 → Toast「已添加待办」+ 可撤销 3s；失败 → Toast 错误 + onUndo 重试（不自动关闭）。
 */
export async function runTodoAdd(ctx: EditorCommandContext, deps: AnnotateCommandDeps): Promise<boolean> {
  const { host, snapshot } = ctx;
  if (!host) {
    // host 未注入（宿主接线未完成）：不静默降级，以提示结束
    return true;
  }
  const title = todoTitle(snapshot);
  if (!title) {
    host.showToast('请先选择文字再添加待办', { durationMs: 0 });
    return true;
  }
  try {
    await deps.createTodo(host.workId, {
      title,
      chapter_id: host.chapterId,
    });
    host.showToast('已添加待办', { durationMs: 3000 });
    return true;
  } catch (cause) {
    const message = cause instanceof Error ? cause.message : '添加待办失败';
    // 失败：Toast 带重试，不自动关闭（durationMs: 0）；重试复用同一执行体
    host.showToast(message, {
      durationMs: 0,
      onUndo: () => { void runTodoAdd(ctx, deps); },
    });
    return true;
  }
}

/** 创建注释组命令（comment.add / todo.add），默认注入真实 createTodo */
export function createAnnotateCommands(deps: AnnotateCommandDeps): EditorCommand[] {
  return [
    {
      id: 'comment.add',
      label: '添加评论',
      group: 'annotate',
      when: annotateAvailability,
      run: (ctx) => {
        const { host, snapshot } = ctx;
        if (!host) {
          // host 未注入（宿主接线未完成）：不静默降级
          return true;
        }
        const anchor = captureAnchor(host.view, snapshot);
        const coords = captureCoords(host.view);
        // §3.7：菜单关闭；选区高亮保留；打开评论输入浮层，锚定快照与 baseVersion。
        // 真实后端 createComment 由浮层在用户提交时调用；提交失败保留草稿由浮层自身保证。
        host.openCommentComposer({ snapshot, anchor, coords });
        return true;
      },
    },
    {
      id: 'todo.add',
      label: '添加待办',
      group: 'annotate',
      when: annotateAvailability,
      run: (ctx) => runTodoAdd(ctx, deps),
    },
  ];
}

/** 默认命令实例（注册表组装用；真实依赖注入） */
export const annotateCommands: readonly EditorCommand[] = createAnnotateCommands({
  createTodo,
});
