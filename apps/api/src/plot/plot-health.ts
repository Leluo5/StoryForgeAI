import type {
  PlotHealthIssue,
  PlotHealthIssueType,
  PlotHealthSeverity,
  PlotHealthSummary
} from '@storyforge/contracts';

// W17 T06 剧情树体检纯规则（剧情强化设计 §4.1 四条）。
// 只读计算：不改数据、不进队列、不阻断保存。
//   孤立节点 isolated_node      （warning）：树内多节点时，节点既无父子也无任何连线
//   线性断链 linear_broken      （warning）：主线单子链上父子之间缺少线性连线（树内已有线性连线才判定）
//   时间倒挂 time_inversion     （error）  ：线性连线两端都有 active 锚点，前置节点落在更后的章节
//   分支未闭合 branch_unclosed  （info）   ：分支末端节点没有汇合回主线/其他分支的出边

export interface HealthNodeInput {
  id: string;
  title: string;
  parent_id: string | null;
  branch_id: string | null;
}

export interface HealthLinkInput {
  id: string;
  source_id: string;
  target_id: string;
  type: 'linear' | 'non_linear';
}

export interface HealthBranchInput {
  id: string;
  name: string;
  parent_node_id: string;
}

export interface HealthAnchorInput {
  node_id: string;
  chapter_id: string;
  status: 'active' | 'invalid';
}

export interface WorkHealthInput {
  nodes: HealthNodeInput[];
  links: HealthLinkInput[];
  branches: HealthBranchInput[];
  anchors: HealthAnchorInput[];
  /** 章序映射（卷序 + 章序，缺章序的章节不入映射，不参与时间倒挂判断） */
  chapterOrder: Map<string, number>;
}

const SEVERITY_RANK: Record<PlotHealthSeverity, number> = { error: 0, warning: 1, info: 2 };

function issue(
  type: PlotHealthIssueType,
  severity: PlotHealthSeverity,
  nodeId: string | null,
  branchId: string | null,
  hint: string,
  idSuffix?: string
): PlotHealthIssue {
  return {
    id: `${type}:${idSuffix ?? nodeId ?? 'branch'}`,
    type,
    severity,
    node_id: nodeId,
    branch_id: branchId,
    hint
  };
}

function buildChildren(nodes: HealthNodeInput[]): Map<string, string[]> {
  const known = new Set(nodes.map((node) => node.id));
  const children = new Map<string, string[]>();
  for (const node of nodes) {
    if (!node.parent_id || !known.has(node.parent_id)) continue;
    const list = children.get(node.parent_id) ?? [];
    list.push(node.id);
    children.set(node.parent_id, list);
  }
  return children;
}

/** 孤立节点：树内多节点时，既无父子连线也无关联的节点 */
function checkIsolated(nodes: HealthNodeInput[], links: HealthLinkInput[]): PlotHealthIssue[] {
  if (nodes.length <= 1) return [];
  const connected = new Set<string>();
  for (const node of nodes) {
    if (node.parent_id) {
      connected.add(node.id);
      connected.add(node.parent_id);
    }
  }
  for (const link of links) {
    connected.add(link.source_id);
    connected.add(link.target_id);
  }
  return nodes
    .filter((node) => !connected.has(node.id))
    .map((node) =>
      issue(
        'isolated_node',
        'warning',
        node.id,
        node.branch_id,
        `节点「${node.title}」既没有父子关系也没有关联，可能是孤立节点`
      )
    );
}

/** 线性断链：主线单子链的父子之间缺少线性连线；树内还没有任何线性连线时不判定，避免新树全量噪音 */
function checkLinearBroken(
  nodes: HealthNodeInput[],
  links: HealthLinkInput[],
  children: Map<string, string[]>
): PlotHealthIssue[] {
  if (!links.some((link) => link.type === 'linear')) return [];
  const linearPairs = new Set<string>();
  for (const link of links) {
    if (link.type !== 'linear') continue;
    linearPairs.add(`${link.source_id}->${link.target_id}`);
    linearPairs.add(`${link.target_id}->${link.source_id}`);
  }
  const known = new Set(nodes.map((node) => node.id));
  const issues: PlotHealthIssue[] = [];
  for (const node of nodes) {
    if (node.branch_id !== null || !node.parent_id || !known.has(node.parent_id)) continue;
    // 父节点只有一个孩子才是「链」的延续；分叉点缺线属预期
    if ((children.get(node.parent_id) ?? []).length !== 1) continue;
    if (linearPairs.has(`${node.parent_id}->${node.id}`)) continue;
    issues.push(
      issue(
        'linear_broken',
        'warning',
        node.id,
        null,
        `节点「${node.title}」与父节点之间缺少线性连线，主线链路可能断裂`
      )
    );
  }
  return issues;
}

/** 时间倒挂：线性连线 source→target，但 source 最早落笔章节晚于 target */
function checkTimeInversion(
  nodes: HealthNodeInput[],
  links: HealthLinkInput[],
  anchors: HealthAnchorInput[],
  chapterOrder: Map<string, number>
): PlotHealthIssue[] {
  const title = new Map(nodes.map((node) => [node.id, node.title]));
  const earliest = new Map<string, number>();
  for (const anchor of anchors) {
    if (anchor.status !== 'active') continue;
    const order = chapterOrder.get(anchor.chapter_id);
    if (order === undefined) continue;
    const current = earliest.get(anchor.node_id);
    if (current === undefined || order < current) earliest.set(anchor.node_id, order);
  }

  const issues: PlotHealthIssue[] = [];
  for (const link of links) {
    if (link.type !== 'linear') continue;
    const sourceOrder = earliest.get(link.source_id);
    const targetOrder = earliest.get(link.target_id);
    if (sourceOrder === undefined || targetOrder === undefined) continue;
    if (sourceOrder <= targetOrder) continue;
    issues.push(
      issue(
        'time_inversion',
        'error',
        link.source_id,
        null,
        `线性前置「${title.get(link.source_id) ?? link.source_id}」落在第 ${sourceOrder + 1} 章，却晚于后续「${title.get(link.target_id) ?? link.target_id}」的第 ${targetOrder + 1} 章`
      )
    );
  }
  return issues;
}

/** 分支未闭合：分支末端（分支内无子节点、无分支内出边）没有指向分支外的出边 */
function checkBranchUnclosed(
  nodes: HealthNodeInput[],
  links: HealthLinkInput[],
  branches: HealthBranchInput[],
  children: Map<string, string[]>
): PlotHealthIssue[] {
  const nodeById = new Map(nodes.map((node) => [node.id, node]));
  const issues: PlotHealthIssue[] = [];
  for (const branch of branches) {
    const members = nodes.filter((node) => node.branch_id === branch.id);
    if (members.length === 0) continue;
    const memberIds = new Set(members.map((node) => node.id));
    for (const node of members) {
      const childInBranch = (children.get(node.id) ?? []).some((childId) => memberIds.has(childId));
      const edgeInBranch = links.some(
        (link) => link.source_id === node.id && memberIds.has(link.target_id)
      );
      if (childInBranch || edgeInBranch) continue;
      // 闭合：存在指向分支外的出边（任意类型连线，或子节点在分支外）
      const closes = links.some(
        (link) => link.source_id === node.id && !memberIds.has(link.target_id)
      ) || (children.get(node.id) ?? []).some((childId) => !memberIds.has(childId));
      if (closes) continue;
      const target = nodeById.get(node.id);
      issues.push(
        issue(
          'branch_unclosed',
          'info',
          node.id,
          branch.id,
          `分支「${branch.name}」的末端节点「${target?.title ?? node.id}」没有汇合回主线或其他分支`,
          `${branch.id}:${node.id}`
        )
      );
    }
  }
  return issues;
}

/** 汇总：总数 + 各严重级别计数（与契约 plotHealthSummarySchema 对齐） */
export function buildWorkHealthSummary(issues: PlotHealthIssue[]): PlotHealthSummary {
  let errors = 0;
  let warnings = 0;
  let infos = 0;
  for (const item of issues) {
    if (item.severity === 'error') errors += 1;
    else if (item.severity === 'warning') warnings += 1;
    else infos += 1;
  }
  return { total: issues.length, errors, warnings, infos };
}

/** 运行四条体检并稳定排序（错误 → 警告 → 提示，同级别按 id） */
export function runWorkHealthCheckup(input: WorkHealthInput): PlotHealthIssue[] {
  const children = buildChildren(input.nodes);
  const issues = [
    ...checkTimeInversion(input.nodes, input.links, input.anchors, input.chapterOrder),
    ...checkLinearBroken(input.nodes, input.links, children),
    ...checkIsolated(input.nodes, input.links),
    ...checkBranchUnclosed(input.nodes, input.links, input.branches, children)
  ];
  return issues.sort(
    (a, b) => SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity] || a.id.localeCompare(b.id)
  );
}
