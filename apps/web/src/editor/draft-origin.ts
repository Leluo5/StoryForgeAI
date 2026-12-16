import type { Node as ProseMirrorNode } from 'prosemirror-model';
import type { DraftSourceType } from '@storyforge/contracts';

// W25b F5 §2.12 草稿来源展示用纯函数：段级 pid 定位 + 来源文案。
// 只读，不改正文；无记录显示「未知」，不猜测来源。

export const DRAFT_SOURCE_LABEL: Record<DraftSourceType, string> = {
  manual: '手工',
  ai_task: 'AI 任务',
  revision_set: '修订集',
  import: '导入',
  rewrite: '改写'
};

/** 光标位置所属段落的 pid（向上找最近带 pid 的块级节点）；找不到返回 undefined */
export function paragraphPidAt(doc: ProseMirrorNode, pos: number): string | undefined {
  const safe = Math.max(0, Math.min(pos, doc.content.size));
  const $pos = doc.resolve(safe);
  for (let depth = $pos.depth; depth >= 0; depth -= 1) {
    const node = $pos.node(depth);
    const pid = (node.attrs as { pid?: unknown } | undefined)?.pid;
    if (typeof pid === 'string' && pid.length > 0) return pid;
  }
  return undefined;
}

/** 来源文案：无记录 → 未知；AI/导入等带版本区间 */
export function draftOriginLabel(
  origin: { source_type: DraftSourceType; summary?: string; from_version: number; to_version: number } | undefined
): string {
  if (!origin) return '未知';
  const label = DRAFT_SOURCE_LABEL[origin.source_type];
  const version = origin.from_version === origin.to_version
    ? `v${origin.to_version}`
    : `v${origin.from_version}→v${origin.to_version}`;
  return `${label} · ${version}`;
}
