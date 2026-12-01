import { documentToMarkdown } from '@storyforge/editor-schema';
import type { Fragment, Node } from 'prosemirror-model';
import type {
  CommandAvailability,
  EditorCommand,
  EditorCommandContext,
  EditorCommandHost,
  SelectionSnapshot,
} from '../types';

// ───────────────────────────── 导出组命令（T10） ─────────────────────────────
// 真源：M-Ed-1 交互细则 §3.7「复制为 Markdown」+ §3.6 无选区变体。
//
// - 复制 Markdown：把选区（快照）子树提取后交 editor-schema 序列化为 Markdown，写入剪贴板，
//   成功 Toast「已复制 Markdown」。
// - 序列化 / 剪贴板失败：回退纯文本 + 提示（§3.7 失败/边界）。
// - 无选区：不渲染（C7 隐藏优于禁用；§3.6「复制 Markdown 不渲染」）。

/** 禁用矩阵 + 无选区隐藏（§3.6 / §3.5）：导出组必须依托非空选区 */
export function exportAvailability(ctx: EditorCommandContext): CommandAvailability {
  const { snapshot } = ctx;
  if (snapshot.to <= snapshot.from) return { available: false, hidden: true };
  if (ctx.readonly) return { available: false, reason: '当前标签只读' };
  if (ctx.saveState === 'conflict' || ctx.saveState === 'recovering') {
    return { available: false, reason: '先解决冲突' };
  }
  return { available: true };
}

/**
 * Fragment → schema JSON 数组（保序）。
 * schema 的 doc 只接受块级内容，而 doc.slice 在选区起点 / 终点落在段落内部时
 * 会产出内联节点（跨段落选区的中段同样是「内联 + 块级」混合）——这些内联节点
 * 按出现顺序合并进一个段落包裹，块级节点原样保留，否则 parseDocument 的
 * doc.check() 拒绝 → 回退纯文本。
 * 遍历用 Fragment.forEach、取值用 node.toJSON()：本环境 Fragment 未挂
 * Symbol.iterator，Array.from 会得到空数组。
 */
function fragmentToContent(fragment: Fragment): Record<string, unknown>[] {
  const blocks: Record<string, unknown>[] = [];
  let pendingInline: Record<string, unknown>[] = [];

  const flushInline = (): void => {
    if (pendingInline.length === 0) return;
    blocks.push({ type: 'paragraph', content: pendingInline });
    pendingInline = [];
  };

  fragment.forEach((node) => {
    if (node.isInline) {
      pendingInline.push(node.toJSON());
      return;
    }
    flushInline();
    blocks.push(node.toJSON());
  });
  flushInline();
  return blocks;
}

/**
 * 提取选区子树并序列化为 Markdown（§3.7 editor-schema 序列化）。
 * - 有选区：按 doc.slice 取真实子树（保留加粗/斜体等标记语义）
 * - 无选区 / 空范围：返回 null（调用方回退纯文本，§3.7 回退策略）
 */
export function selectionToMarkdown(view: { state: { doc: Node } }, snapshot: SelectionSnapshot): string | null {
  if (snapshot.to <= snapshot.from) return null;
  const doc = view.state.doc;
  const from = Math.min(Math.max(0, snapshot.from), doc.content.size);
  const to = Math.min(Math.max(from, snapshot.to), doc.content.size);
  if (to <= from) return null;
  const fragment = doc.slice(from, to).content;
  if (fragment.size === 0) return null;
  return documentToMarkdown({ type: 'doc', content: fragmentToContent(fragment) });
}

async function runCopyMarkdown(ctx: EditorCommandContext, host: EditorCommandHost): Promise<boolean> {
  const { snapshot } = ctx;
  let markdown: string | null;
  try {
    markdown = selectionToMarkdown(host.view, snapshot);
  } catch {
    markdown = null;
    host.showToast('Markdown 序列化失败，已复制纯文本', { durationMs: 3000 });
  }
  // 序列化成功用 Markdown；null（无选区 / 空范围 / 序列化失败）回退快照纯文本
  const text = markdown ?? snapshot.text;
  try {
    await host.clipboard.writeText(text);
    host.showToast('已复制 Markdown', { durationMs: 3000 });
  } catch (cause) {
    host.showToast(cause instanceof Error ? cause.message : '复制 Markdown 失败', { durationMs: 0 });
  }
  return true;
}

/** 创建导出组命令（export.copyMarkdown） */
export function createExportCommands(): EditorCommand[] {
  return [
    {
      id: 'export.copyMarkdown',
      label: '复制 Markdown',
      group: 'export',
      when: exportAvailability,
      run: (ctx) => {
        if (!ctx.host) return true;
        return runCopyMarkdown(ctx, ctx.host);
      },
    },
  ];
}

/** 默认命令实例（注册表组装用；host 由 buildCommandContext 在菜单打开时注入） */
export const exportCommands: readonly EditorCommand[] = createExportCommands();