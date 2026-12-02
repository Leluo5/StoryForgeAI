import type {
  PlotBranch,
  PlotGroup,
  PlotLink,
  PlotNode,
  PlotVersionDiff
} from '@storyforge/contracts';

/**
 * 全树快照（plot_versions.snapshot）：含所有分支，与当前视图无关。
 * 节点为契约 PlotNode 全字段，便于 diff 直接返回前端可渲染对象。
 */
export interface PlotSnapshot {
  schema_version: 2;
  tree: { title: string };
  branches: PlotBranch[];
  nodes: PlotNode[];
  links: PlotLink[];
  groups: PlotGroup[];
}

export interface SnapshotDiff {
  added_nodes: PlotNode[];
  removed_nodes: PlotNode[];
  modified_nodes: PlotNode[];
  added_links: PlotLink[];
  removed_links: PlotLink[];
  added_branches: PlotBranch[];
  removed_branches: PlotBranch[];
}

export function emptySnapshot(): PlotSnapshot {
  return { schema_version: 2, tree: { title: '' }, branches: [], nodes: [], links: [], groups: [] };
}

// 节点内容比对字段（§5.3）：id 相同则逐字段比较，任一不同计修改
const NODE_COMPARED_FIELDS = [
  'title',
  'summary',
  'content',
  'attributes',
  'position',
  'parent_id',
  'sibling_order',
  'group_id',
  'branch_id'
] as const;

// 稳定序列化：jsonb 读回后键序可能变化，直接 JSON.stringify 会误判为修改
function stableStringify(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b));
    return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${stableStringify(item)}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

function nodeChanged(base: PlotNode, target: PlotNode): boolean {
  return NODE_COMPARED_FIELDS.some(
    (field) => stableStringify(base[field]) !== stableStringify(target[field])
  );
}

function linkKey(link: PlotLink): string {
  return `${link.source_id}|${link.target_id}|${link.type}`;
}

/** 纯函数：两快照差异；不涉及版本号，版本号由调用方补齐 */
export function diffSnapshots(base: PlotSnapshot, target: PlotSnapshot): SnapshotDiff {
  const baseNodes = new Map(base.nodes.map((node) => [node.id, node]));
  const targetNodes = new Map(target.nodes.map((node) => [node.id, node]));

  const added_nodes = target.nodes.filter((node) => !baseNodes.has(node.id));
  const removed_nodes = base.nodes.filter((node) => !targetNodes.has(node.id));
  const modified_nodes = target.nodes.filter((node) => {
    const before = baseNodes.get(node.id);
    return before !== undefined && nodeChanged(before, node);
  });

  const baseLinks = new Set(base.links.map(linkKey));
  const targetLinks = new Set(target.links.map(linkKey));
  const added_links = target.links.filter((link) => !baseLinks.has(linkKey(link)));
  const removed_links = base.links.filter((link) => !targetLinks.has(linkKey(link)));

  const baseBranchIds = new Set(base.branches.map((branch) => branch.id));
  const targetBranchIds = new Set(target.branches.map((branch) => branch.id));
  const added_branches = target.branches.filter((branch) => !baseBranchIds.has(branch.id));
  const removed_branches = base.branches.filter((branch) => !targetBranchIds.has(branch.id));

  return {
    added_nodes,
    removed_nodes,
    modified_nodes,
    added_links,
    removed_links,
    added_branches,
    removed_branches
  };
}

/** diff_summary 只落计数，明细按需实时计算（§5.3 第 5 点） */
export function summarizeSnapshotDiff(diff: SnapshotDiff): Record<string, number> {
  return {
    added_nodes: diff.added_nodes.length,
    removed_nodes: diff.removed_nodes.length,
    modified_nodes: diff.modified_nodes.length,
    added_links: diff.added_links.length,
    removed_links: diff.removed_links.length,
    added_branches: diff.added_branches.length,
    removed_branches: diff.removed_branches.length
  };
}

/** 补齐版本号，输出契约 PlotVersionDiff */
export function toVersionDiff(
  diff: SnapshotDiff,
  baseVersionNo: number,
  targetVersionNo: number
): PlotVersionDiff {
  return { base_version_no: baseVersionNo, target_version_no: targetVersionNo, ...diff };
}
