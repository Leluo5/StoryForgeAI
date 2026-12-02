import type { ProseMirrorNode, PlotTextAnchor } from '@storyforge/contracts';

// 正文锚点前端纯函数（T15）：段落提取、摘要截断、按章分组与状态文案。
// 只处理契约里的 ProseMirrorNode 结构，不依赖 ProseMirror 运行时，保证可单测。

/** 承载块级 pid 的节点类型（与 editor-schema pid.ts 一致） */
const PID_BLOCK_TYPES = new Set(['paragraph', 'heading']);

/** excerpt 上限（契约 createPlotTextAnchorRequestSchema） */
export const ANCHOR_EXCERPT_MAX = 120;

export interface PlotParagraphOption {
  pid: string;
  text: string;
}

export const ANCHOR_STATUS_LABEL: Record<PlotTextAnchor['status'], string> = {
  active: '有效',
  invalid: '段落已删除'
};

/** 递归拼接节点文本（不含 pid 等属性） */
export function nodeText(node: ProseMirrorNode): string {
  if (typeof node.text === 'string') return node.text;
  return (node.content ?? []).map(nodeText).join('');
}

/** 收集文档中可关联的顶层段落/标题（pid 为空的不展示） */
export function collectParagraphs(document: ProseMirrorNode): PlotParagraphOption[] {
  const result: PlotParagraphOption[] = [];
  for (const node of document.content ?? []) {
    if (!PID_BLOCK_TYPES.has(node.type)) continue;
    const pid = node.attrs?.pid;
    if (typeof pid !== 'string' || pid.length === 0) continue;
    result.push({ pid, text: nodeText(node).trim() });
  }
  return result;
}

/** 生成锚点摘要：压缩空白并截断到 120 字（超长补省略号） */
export function anchorExcerpt(text: string, max = ANCHOR_EXCERPT_MAX): string {
  const normalized = text.replace(/\s+/g, ' ').trim();
  if (normalized.length <= max) return normalized;
  return `${normalized.slice(0, Math.max(0, max - 1))}…`;
}

export interface PlotAnchorGroup {
  chapterId: string;
  anchors: PlotTextAnchor[];
}

/** 按章节分组（保持服务端返回顺序，组内保持创建顺序） */
export function groupAnchorsByChapter(anchors: readonly PlotTextAnchor[]): PlotAnchorGroup[] {
  const groups = new Map<string, PlotTextAnchor[]>();
  for (const anchor of anchors) {
    const list = groups.get(anchor.chapter_id) ?? [];
    list.push(anchor);
    groups.set(anchor.chapter_id, list);
  }
  return [...groups.entries()].map(([chapterId, list]) => ({ chapterId, anchors: list }));
}

/** 章节标题兜底：找不到时显示短 id，避免整块空标题 */
export function chapterLabel(chapters: ReadonlyArray<{ id: string; title: string }>, chapterId: string): string {
  return chapters.find((chapter) => chapter.id === chapterId)?.title ?? `章节 ${chapterId.slice(0, 8)}`;
}
