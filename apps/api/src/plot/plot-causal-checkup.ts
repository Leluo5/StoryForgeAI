// M3c-6 T11 因果链体检 —— 图构建与 C-01–C-05（因果链体检设计 §6.1/§6.2）。
// 纯函数，只读计算，不修改数据、不阻断保存：
//   C-01 因果环（error）：cause / precondition 子图存在环
//   C-02 因果倒置（error）：因果边 source→target，但线性路径从 target 可达 source
//   C-03 有果无因（error）：节点 causal_role='effect' 且无入边 cause / precondition
//   C-04 因未落笔（warning）：因果边源未落笔、目标已落笔
//   C-05 阻断冲突（warning）：block 边两端都已落笔
// 作用域：branch_id 为空覆盖主线与全部分支，逐组检查（§6.1）；跨组连线不参与检查。
// 落笔判定：有 active 锚点以锚点为准；否则退回非空 content，并在问题标 inferred=true（§6.2）。

import type {
  PlotCausalCheckupGroup,
  PlotCausalCheckupResponse,
  PlotCausalCheckupSummary,
  PlotCausalIssue,
  PlotLinkCausalType,
  PlotNodeCausalRole
} from '@storyforge/contracts';

export interface CausalNodeInput {
  id: string;
  /** null 即主线节点 */
  branch_id: string | null;
  content: string;
  causal_role: PlotNodeCausalRole;
  /** 存在 active 正文锚点即视为已落笔（§6.2 落笔判定优先级） */
  has_active_anchor: boolean;
}

export interface CausalLinkInput {
  id: string;
  source_id: string;
  target_id: string;
  type: 'linear' | 'non_linear';
  causal_type: PlotLinkCausalType | null;
}

export interface CausalCheckupInput {
  nodes: CausalNodeInput[];
  links: CausalLinkInput[];
  /** 指定时只检查该分支；null / undefined 均覆盖主线与全部分支（HTTP 层 undefined 即全部分支） */
  branch_id?: string | null | undefined;
}

const CAUSAL_TYPES: ReadonlySet<PlotLinkCausalType> = new Set(['cause', 'precondition', 'block']);

/** 节点落笔判定：锚点优先，锚点不可用时退回非空正文（返回 inferred 表示是否用了正文推断） */
function writtenState(node: CausalNodeInput): { written: boolean; inferred: boolean } {
  if (node.has_active_anchor) return { written: true, inferred: false };
  return { written: node.content.trim().length > 0, inferred: true };
}

/** 邻接表：只保留 keep 通过的边 */
function buildAdjacency(
  links: CausalLinkInput[],
  keep: (link: CausalLinkInput) => boolean
): Map<string, string[]> {
  const adjacency = new Map<string, string[]>();
  for (const link of links) {
    if (!keep(link)) continue;
    const list = adjacency.get(link.source_id) ?? [];
    list.push(link.target_id);
    adjacency.set(link.source_id, list);
  }
  return adjacency;
}

function canReach(adjacency: Map<string, string[]>, from: string, to: string): boolean {
  if (from === to) return true;
  const seen = new Set<string>([from]);
  const stack = [from];
  while (stack.length > 0) {
    const current = stack.pop()!;
    for (const next of adjacency.get(current) ?? []) {
      if (next === to) return true;
      if (seen.has(next)) continue;
      seen.add(next);
      stack.push(next);
    }
  }
  return false;
}

function summaryOf(issues: PlotCausalIssue[]): PlotCausalCheckupSummary {
  let errors = 0;
  let warnings = 0;
  let infos = 0;
  for (const issue of issues) {
    if (issue.severity === 'error') errors += 1;
    else if (issue.severity === 'warning') warnings += 1;
    else infos += 1;
  }
  return { total: issues.length, errors, warnings, infos };
}

/** 单分支内的五条规则；nodes 为该分支的节点，links 为两端都在该分支的因果连线 */
function checkBranch(branchId: string | null, nodes: CausalNodeInput[], links: CausalLinkInput[]): PlotCausalIssue[] {
  const issues: PlotCausalIssue[] = [];
  const nodeById = new Map(nodes.map((node) => [node.id, node]));
  const causalLinks = links.filter(
    (link) => link.causal_type !== null && CAUSAL_TYPES.has(link.causal_type) && nodeById.has(link.source_id) && nodeById.has(link.target_id)
  );
  const causePrecondition = causalLinks.filter(
    (link) => link.causal_type === 'cause' || link.causal_type === 'precondition'
  );
  const causeAdjacency = buildAdjacency(
    causePrecondition,
    (link) => link.causal_type === 'cause' || link.causal_type === 'precondition'
  );

  // C-01 因果环：cause/precondition 子图里，target 能回到 source 即该边在环上
  for (const link of causePrecondition) {
    if (!canReach(causeAdjacency, link.target_id, link.source_id)) continue;
    issues.push({
      code: 'C-01',
      severity: 'error',
      node_id: link.source_id,
      link_id: link.id,
      branch_id: branchId,
      message: `因果环：${link.source_id} → ${link.target_id} 与其他因果边构成环路`
    });
  }

  // C-02 因果倒置：线性顺序上 target 先于 source（排除当前边）
  for (const link of causalLinks) {
    const adjacencyWithoutSelf = buildAdjacency(
      links.filter((item) => item.id !== link.id && nodeById.has(item.source_id) && nodeById.has(item.target_id)),
      (item) => item.type === 'linear'
    );
    if (!canReach(adjacencyWithoutSelf, link.target_id, link.source_id)) continue;
    issues.push({
      code: 'C-02',
      severity: 'error',
      node_id: link.source_id,
      link_id: link.id,
      branch_id: branchId,
      message: `因果倒置：线性顺序上 ${link.target_id} 先于 ${link.source_id}，与因果方向相反`
    });
  }

  // C-03 有果无因：标 effect 且没有 cause/precondition 入边
  const hasCausalIncoming = new Set(causePrecondition.map((link) => link.target_id));
  for (const node of nodes) {
    if (node.causal_role !== 'effect') continue;
    if (hasCausalIncoming.has(node.id)) continue;
    issues.push({
      code: 'C-03',
      severity: 'error',
      node_id: node.id,
      link_id: null,
      branch_id: branchId,
      message: `有果无因：节点 ${node.id} 标为后果，但没有因果入边`
    });
  }

  // C-04 因未落笔 / C-05 阻断冲突
  for (const link of causalLinks) {
    const source = nodeById.get(link.source_id)!;
    const target = nodeById.get(link.target_id)!;
    const sourceState = writtenState(source);
    const targetState = writtenState(target);
    const inferred = sourceState.inferred || targetState.inferred;
    if (!sourceState.written && targetState.written) {
      issues.push({
        code: 'C-04',
        severity: 'warning',
        node_id: link.source_id,
        link_id: link.id,
        branch_id: branchId,
        message: `因未落笔：${link.source_id} 还没有正文，但结果 ${link.target_id} 已落笔`,
        ...(inferred ? { inferred: true } : {})
      });
    }
    if (link.causal_type === 'block' && sourceState.written && targetState.written) {
      issues.push({
        code: 'C-05',
        severity: 'warning',
        node_id: link.target_id,
        link_id: link.id,
        branch_id: branchId,
        message: `阻断冲突：${link.source_id} 与 ${link.target_id} 都已落笔，阻断关系可能已失效`,
        ...(inferred ? { inferred: true } : {})
      });
    }
  }

  return issues;
}

/**
 * 运行因果体检，返回按分支分组的问题。
 * 未指定 branch_id 时覆盖主线与全部分支；分组顺序为主线在前，其余按节点首次出现顺序。
 */
export function runCausalCheckup(input: CausalCheckupInput): PlotCausalCheckupGroup[] {
  const scopedNodes =
    input.branch_id === undefined
      ? input.nodes
      : input.nodes.filter((node) => node.branch_id === input.branch_id);

  const groups = new Map<string | null, CausalNodeInput[]>();
  for (const node of scopedNodes) {
    const list = groups.get(node.branch_id) ?? [];
    list.push(node);
    groups.set(node.branch_id, list);
  }

  const branchOrder = [...groups.keys()].sort((a, b) => {
    if (a === b) return 0;
    if (a === null) return -1;
    if (b === null) return 1;
    return 0;
  });

  const result: PlotCausalCheckupGroup[] = [];
  for (const branchId of branchOrder) {
    const nodes = groups.get(branchId) ?? [];
    const nodeIds = new Set(nodes.map((node) => node.id));
    // 跨组连线不参与检查（§6.1 第 3 条）；创建时已拒绝
    const links = input.links.filter(
      (link) => nodeIds.has(link.source_id) && nodeIds.has(link.target_id)
    );
    const issues = checkBranch(branchId, nodes, links);
    if (issues.length === 0) continue;
    result.push({ branch_id: branchId, issues, summary: summaryOf(issues) });
  }
  return result;
}

/** 组装接口响应：分组 + 全局汇总（与契约 plotCausalCheckupResponseSchema 对齐） */
export function buildCausalCheckupResponse(groups: PlotCausalCheckupGroup[]): PlotCausalCheckupResponse {
  const issues = groups.flatMap((group) => group.issues);
  return { groups, summary: summaryOf(issues) };
}
