import {
  plotNodeDraftContextSchema,
  type PlotNodeDraftContext
} from '@storyforge/contracts';

// W17 T08 节点到正文纯函数（剧情强化设计 §五）。
// - 渲染「本章剧情节点 / 前置剧情 / 归属角色」提示词块，供真实章节 Provider 拼进 <PLOT_NODE_CONTEXT>；
// - 接受 AI 修订后从「接受前 / 接受后」正文挑出第一条变更段落，作为起草锚点（来源 draft）。

export interface DraftAnchorTarget {
  paragraph_pid: string;
  excerpt: string;
}

const CONTENT_FALLBACK_CHARS = 300;

interface BlockEntry {
  pid: string;
  text: string;
}

interface BlockNode {
  type?: unknown;
  attrs?: { pid?: unknown } | undefined;
  content?: unknown;
  text?: unknown;
}

function textOf(node: BlockNode): string {
  const parts: string[] = [];
  if (typeof node.text === 'string') parts.push(node.text);
  if (Array.isArray(node.content)) {
    for (const child of node.content) {
      if (child && typeof child === 'object') parts.push(textOf(child as BlockNode));
    }
  }
  return parts.join('');
}

/** 块级节点的 pid 与纯文本（段落 / 标题等，递归覆盖列表内段落；无 pid 的块跳过） */
function collectBlocks(document: unknown): BlockEntry[] {
  if (!document || typeof document !== 'object') return [];
  const blocks: BlockEntry[] = [];
  const walk = (node: BlockNode): void => {
    const pid = node.attrs?.pid;
    if (typeof pid === 'string' && pid.length > 0) {
      blocks.push({ pid, text: textOf(node).trim() });
    }
    if (Array.isArray(node.content)) {
      for (const child of node.content) {
        if (child && typeof child === 'object') walk(child as BlockNode);
      }
    }
  };
  walk(document as BlockNode);
  return blocks;
}

/**
 * 挑选起草锚点：接受后第一条新增或文本变化的块级段落；无变化（占位接受 / 拒绝）返回 null。
 * 优先取有文字的变更块，避免锚到空段落；excerpt 截断 120 字（与锚点契约一致）。
 */
export function pickDraftAnchorTarget(before: unknown, after: unknown): DraftAnchorTarget | null {
  const beforeText = new Map(collectBlocks(before).map((block) => [block.pid, block.text]));
  const changed = collectBlocks(after).filter(
    (block) => !beforeText.has(block.pid) || beforeText.get(block.pid) !== block.text
  );
  const target = changed.find((block) => block.text.length > 0) ?? changed[0];
  if (!target) return null;
  return { paragraph_pid: target.pid, excerpt: target.text.slice(0, 120) };
}

function clip(text: string, limit: number): string {
  return text.length <= limit ? text : text.slice(0, limit);
}

/**
 * 从 input_summary 解析并渲染节点起草上下文。
 * 缺失或畸形一律返回空串：不阻断普通章节任务（开关关闭 / 非节点起草任务）。
 */
export function renderPlotNodeDraftPromptBlock(
  inputSummary: Record<string, unknown> | null | undefined
): string {
  const parsed = plotNodeDraftContextSchema.safeParse(inputSummary?.plot_node_draft);
  if (!parsed.success) return '';
  const context: PlotNodeDraftContext = parsed.data;

  const lines = [`【本章剧情节点】${context.node.title}`];
  const summary = context.node.summary?.trim() || clip(context.node.content.trim(), CONTENT_FALLBACK_CHARS);
  if (summary) lines.push(`概要：${summary}`);

  if (context.preceding.length > 0) {
    lines.push('【前置剧情】');
    context.preceding.forEach((item, index) => {
      const text = item.summary?.trim();
      lines.push(`${index + 1}. ${item.title}${text ? `：${text}` : ''}`);
    });
  }

  if (context.characters.length > 0) {
    lines.push('【归属角色】');
    for (const character of context.characters) {
      lines.push(`- ${character.name}${character.one_line ? `：${character.one_line}` : ''}`);
    }
  }

  return lines.join('\n');
}
