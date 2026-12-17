import { randomUUID } from 'node:crypto';
import type { ProseMirrorNode } from '@storyforge/contracts';

// ============================================================================
// W21 T05 · 批量与结构操作纯函数
// 依据：docs/01-产品与设计/章节导航强化设计.md §五
//   - 批量重命名：「第 N 章」连续编号，预览前 5 条。
//   - 合并章节：按当前顺序拼接正文；重复 pid 重新生成并把旧 pid 报告给服务层，
//     由服务层把对应锚点标失效（不静默指向错误段落）。
// ============================================================================

export interface OrderedChapter {
  id: string;
  title: string;
  volume_id: string;
  position: number;
  volume_position: number;
}

/** 章内顺序：卷位置 → 章位置（用于批量重命名/合并的稳定顺序） */
export function orderChapters<T extends OrderedChapter>(chapters: T[]): T[] {
  return chapters.slice().sort((left, right) =>
    left.volume_position - right.volume_position
    || left.volume_id.localeCompare(right.volume_id)
    || left.position - right.position
  );
}

/** 「第 N 章」连续编号；返回 id → 新标题与预览前 5 条 */
export function planRename(
  chapters: OrderedChapter[],
  start: number
): { titles: Map<string, string>; preview: Array<{ id: string; title: string }> } {
  const titles = new Map<string, string>();
  const preview: Array<{ id: string; title: string }> = [];
  orderChapters(chapters).forEach((chapter, index) => {
    const title = `第 ${start + index} 章`;
    titles.set(chapter.id, title);
    if (preview.length < 5) preview.push({ id: chapter.id, title });
  });
  return { titles, preview };
}

export interface MergeDocumentsResult {
  document: ProseMirrorNode;
  /** 合并过程中因重复而被重新生成的原 pid（服务层把这些 pid 的锚点标失效） */
  duplicatePids: string[];
}

const PID_BLOCK_TYPES = new Set(['paragraph', 'heading']);

function cloneNode(node: ProseMirrorNode): ProseMirrorNode {
  return JSON.parse(JSON.stringify(node)) as ProseMirrorNode;
}

/** 递归重写重复 pid；返回该子树内出现的旧 pid 集合 */
function rewritePids(
  node: ProseMirrorNode,
  seen: Set<string>,
  duplicates: Set<string>,
  newPid: () => string
): void {
  if (PID_BLOCK_TYPES.has(node.type)) {
    const attrs = node.attrs ?? {};
    const pid = attrs.pid;
    if (typeof pid === 'string' && pid.length > 0) {
      if (seen.has(pid)) {
        duplicates.add(pid);
        node.attrs = { ...attrs, pid: newPid() };
      } else {
        seen.add(pid);
      }
    }
  }
  for (const child of node.content ?? []) {
    rewritePids(child, seen, duplicates, newPid);
  }
}

/** 合并章节正文：第一份文档为目标章，其余按顺序追加到目标末尾 */
export function mergeChapterDocuments(
  documents: ProseMirrorNode[],
  newPid: () => string = () => randomUUID()
): MergeDocumentsResult {
  const [target, ...rest] = documents;
  if (!target) {
    return { document: { type: 'doc', content: [] }, duplicatePids: [] };
  }
  const seen = new Set<string>();
  const duplicates = new Set<string>();
  const merged: ProseMirrorNode = cloneNode(target);
  const content: ProseMirrorNode[] = [];
  for (const source of [target, ...rest]) {
    const copy = cloneNode(source);
    rewritePids(copy, seen, duplicates, newPid);
    for (const child of copy.content ?? []) content.push(child);
  }
  return { document: { ...merged, content }, duplicatePids: [...duplicates] };
}
