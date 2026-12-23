import { createContext, useContext } from 'react';
import type {
  ArchivedOwnerNode,
  PlotBranch,
  PlotBranchScope,
  PlotGroup,
  PlotHealthIssueType,
  PlotHealthSeverity,
  PlotLink,
  PlotLinkCausalType,
  PlotNodeCausalRole,
  PlotMountNode,
  PlotNode,
  PlotNodeAttributes,
  PlotNodeOrigin,
  PlotNodeOwner,
  PlotNodeStatus,
  PlotNodeStatusSource,
  PlotTree,
  PlotTreeResponse,
  PlotVersion,
  PlotVersionDiff
} from '@storyforge/contracts';
import { ApiError } from '../api/client';
import type { PlotClient, PlotRollbackOutcome } from './plot-client';
import type { PositionUpdate } from './plot-layout';

// 整树前端状态与纯查询函数（02-技术方案 §6.2）

export interface PlotData {
  tree: PlotTree | null;
  nodes: PlotNode[];
  links: PlotLink[];
  groups: PlotGroup[];
  /** 结构乐观锁版本 */
  version: number;
}

export interface PlotFilters {
  origin?: PlotNodeOrigin | 'all';
  groupId?: string | 'all' | 'ungrouped';
}

export interface PlotNodeDraft {
  title: string;
  summary?: string | null;
  content?: string;
  attributes?: PlotNodeAttributes;
  position?: { x: number; y: number };
  parent_id?: string | null;
  sibling_order?: number;
  group_id?: string | null;
  origin?: PlotNodeOrigin;
}

export interface PlotNodePatch {
  title?: string;
  summary?: string | null;
  content?: string;
  attributes?: PlotNodeAttributes;
}

export interface PlotBranchDraft {
  parent_node_id: string;
  name: string;
  /** 作为子分支：仅当当前作用域是一级分支时可用 */
  as_child: boolean;
}

export interface PlotStore {
  workId: string;
  /** 剧情客户端（锚点等子组件复用，避免默认直连网络） */
  client: PlotClient;
  data: PlotData;
  loading: boolean;
  error: string;
  notice: string;
  busy: boolean;
  selectedNodeId: string | null;
  selectedLinkId: string | null;
  view: 'canvas' | 'list';
  /** 分支列表（随整树读取返回；无分支为空数组） */
  branches: PlotBranch[];
  /** 当前读取作用域：main 或分支 uuid */
  branchScope: PlotBranchScope;
  /** 分支视图下的挂载点快照（只读）；主线为 null */
  mountNode: PlotMountNode | null;
  /** 「显示归档角色剧情」：URL > localStorage > 默认 false（按作品） */
  includeArchivedOwner: boolean;
  /** M3c-2：节点归属（随树读取返回，不额外请求） */
  owners: PlotNodeOwner[];
  /** M3c-2：因专属归属者全部归档而隐藏的节点，仅用于单端连线 stub */
  archivedOwnerNodes: ArchivedOwnerNode[];
  /** 剧情版本列表（按版本号倒序，不含快照） */
  versions: PlotVersion[];
  versionsLoading: boolean;
  /** 正文锚点变更计数：命令面板建立关联后驱动节点详情列表刷新 */
  anchorRevision: number;
  /** 通知锚点已变更（列表按计数重新拉取） */
  notifyAnchorsChanged(): void;
  lastLayoutSnapshot: PositionUpdate[] | null;
  setError(message: string): void;
  setNotice(message: string): void;
  selectNode(nodeId: string | null): void;
  selectLink(linkId: string | null): void;
  setView(view: 'canvas' | 'list'): void;
  /** 切换归档剧情开关：写本地偏好并按新参数重新拉取整树 */
  setIncludeArchivedOwner(next: boolean): Promise<void>;
  /** 切换分支作用域：main 或分支 id，按新作用域重新拉取整树 */
  setBranchScope(scope: PlotBranchScope): Promise<void>;
  createBranch(input: PlotBranchDraft): Promise<boolean>;
  renameBranch(branchId: string, name: string): Promise<boolean>;
  /** 同父级分支上下移动（批量写 sort_order） */
  moveBranch(branchId: string, direction: -1 | 1): Promise<boolean>;
  /** 读取版本列表 */
  loadVersions(): Promise<void>;
  /** 手动保存版本（只填备注） */
  saveVersion(note?: string): Promise<boolean>;
  /** 与当前结构对比指定版本 */
  diffVersion(versionNo: number): Promise<PlotVersionDiff | undefined>;
  /** 回滚到指定版本；成功后刷新整树与版本列表 */
  rollbackVersion(versionNo: number): Promise<PlotRollbackOutcome | undefined>;
  reload(): Promise<void>;
  createTree(title?: string): Promise<boolean>;
  addNode(input: PlotNodeDraft): Promise<PlotNode | undefined>;
  patchNode(nodeId: string, patch: PlotNodePatch): Promise<boolean>;
  /** W17 T06：手改落笔状态（null 清除手改、回到锚点推导） */
  updateNodeStatus(nodeId: string, status: PlotNodeStatus | null): Promise<boolean>;
  removeNode(nodeId: string): Promise<boolean>;
  moveNode(nodeId: string, parentId: string | null, siblingOrder?: number): Promise<boolean>;
  assignGroup(nodeId: string, groupId: string | null): Promise<boolean>;
  savePositions(updates: PositionUpdate[]): Promise<boolean>;
  applyLayout(positions: Record<string, { x: number; y: number }>): Promise<boolean>;
  undoLayout(): Promise<void>;
  addLink(
    sourceId: string,
    targetId: string,
    type: PlotLink['type'],
    label?: string | null,
    causalType?: PlotLinkCausalType | null
  ): Promise<boolean>;
  /** M3c-6 T12：修改连线因果类型 / 标签 */
  updateLink(
    linkId: string,
    patch: { causal_type?: PlotLinkCausalType | null; label?: string | null }
  ): Promise<boolean>;
  removeLink(linkId: string): Promise<boolean>;
  addGroup(name: string, kind: PlotGroup['kind']): Promise<boolean>;
  renameGroup(groupId: string, name: string): Promise<boolean>;
  removeGroup(groupId: string): Promise<boolean>;
  exportJson(): Promise<string>;
  importJson(text: string): Promise<boolean>;
}

export const PlotStoreContext = createContext<PlotStore | null>(null);

export function usePlotStore(): PlotStore {
  const store = useContext(PlotStoreContext);
  if (!store) throw new Error('usePlotStore 必须在 PlotStoreProvider 内使用');
  return store;
}

export function emptyPlotData(): PlotData {
  return { tree: null, nodes: [], links: [], groups: [], version: 0 };
}

export function toPlotData(response: PlotTreeResponse): PlotData {
  return {
    tree: response.tree,
    nodes: response.nodes,
    links: response.links,
    groups: response.groups,
    version: response.tree?.version ?? 0
  };
}

/** 含根节点的子树 id 集合（用于删除前影响提示与本地级联清理） */
export function subtreeIds(nodes: PlotNode[], rootId: string): string[] {
  const children = new Map<string | null, string[]>();
  for (const node of nodes) {
    const list = children.get(node.parent_id) ?? [];
    list.push(node.id);
    children.set(node.parent_id, list);
  }
  const result: string[] = [];
  const stack = [rootId];
  while (stack.length > 0) {
    const id = stack.pop()!;
    result.push(id);
    stack.push(...(children.get(id) ?? []));
  }
  return result;
}

function compareBySibling(a: PlotNode, b: PlotNode): number {
  return a.sibling_order - b.sibling_order || a.title.localeCompare(b.title, 'zh') || a.id.localeCompare(b.id);
}

/** 列表视图行：先序展开，父节点缺失的节点视为根 */
export function buildTreeRows(nodes: PlotNode[]): Array<{ node: PlotNode; depth: number }> {
  const ids = new Set(nodes.map((node) => node.id));
  const children = new Map<string | null, PlotNode[]>();
  for (const node of nodes) {
    const parent = node.parent_id && ids.has(node.parent_id) ? node.parent_id : null;
    const list = children.get(parent) ?? [];
    list.push(node);
    children.set(parent, list);
  }
  for (const list of children.values()) list.sort(compareBySibling);

  const rows: Array<{ node: PlotNode; depth: number }> = [];
  const stack: Array<{ node: PlotNode; depth: number }> = (children.get(null) ?? [])
    .map((node) => ({ node, depth: 0 }))
    .reverse();
  while (stack.length > 0) {
    const entry = stack.pop()!;
    rows.push(entry);
    const kids = children.get(entry.node.id) ?? [];
    for (let index = kids.length - 1; index >= 0; index -= 1) {
      stack.push({ node: kids[index]!, depth: entry.depth + 1 });
    }
  }
  return rows;
}

/** 关键词（标题/概要/正文/受控属性）+ 来源 + 分组过滤，大小写不敏感 */
export function filterPlotNodes(nodes: PlotNode[], search: string, filters: PlotFilters = {}): PlotNode[] {
  const keyword = search.trim().toLowerCase();
  return nodes.filter((node) => {
    if (filters.origin && filters.origin !== 'all' && node.origin !== filters.origin) return false;
    if (filters.groupId && filters.groupId !== 'all') {
      if (filters.groupId === 'ungrouped' ? node.group_id !== null : node.group_id !== filters.groupId) return false;
    }
    if (!keyword) return true;
    const haystack = [
      node.title,
      node.summary ?? '',
      node.content,
      node.attributes.time_point ?? '',
      node.attributes.place ?? '',
      node.attributes.status ?? ''
    ]
      .join('\n')
      .toLowerCase();
    return haystack.includes(keyword);
  });
}

export function nextSiblingOrder(nodes: PlotNode[], parentId: string | null): number {
  const siblings = nodes.filter((node) => node.parent_id === parentId);
  return siblings.reduce((max, node) => Math.max(max, node.sibling_order + 1), 0);
}

const IMPORT_REASON_LABEL: Record<string, string> = {
  duplicate_id: '节点 id 重复',
  invalid_parent: '父节点引用缺失',
  parent_cycle: '父子层级形成循环',
  invalid_link: '关联引用缺失',
  link_cycle: '线性关联形成循环',
  invalid_group: '分组引用缺失',
  schema_version: 'schema 版本不匹配',
  node_limit: '节点数量超出上限'
};

const ERROR_LABEL: Record<string, string> = {
  PLOT_VERSION_CONFLICT: '剧情结构已被更新，请刷新后重试',
  PLOT_TREE_EXISTS: '该作品已存在剧情树',
  PLOT_PARENT_CYCLE: '不能形成循环层级',
  PLOT_LINK_CYCLE: '该关联会形成循环，请调整',
  PLOT_LINK_SELF: '关联两端不能是同一节点',
  PLOT_LINK_EXISTS: '该关联已存在',
  PLOT_CAUSAL_BRANCH_MISMATCH: '因果连线不能跨分支，请在同一分支内建立',
  PLOT_CAUSAL_DISABLED: '因果链体检未开启',
  PLOT_GROUP_NAME_EXISTS: '分组名称已存在',
  PLOT_START_NODE_MISSING: '起点节点已被删除，请重新选择挂接位置',
  PLOT_SESSION_RUNNING: '推衍会话正在生成中，请稍后',
  PLOT_STEP_RUNNING: '当前步骤仍在生成中，请稍后',
  PLOT_SESSION_FINISHED: '推衍会话已结束',
  PLOT_SESSION_NOT_READY: '推衍会话尚未就绪',
  PLOT_CANDIDATE_CONFIRMED: '该候选已完成回写',
  PLOT_CANDIDATE_REJECTED: '该候选已被拒绝',
  PLOT_BRANCH_UNKNOWN: '所选分支不存在',
  PLOT_BRANCH_LIMIT: '分支数量已达上限',
  PLOT_BRANCH_DEPTH_EXCEEDED: '分支最多两层，不能继续建子分支',
  PLOT_BRANCH_MOUNT_MISSING: '挂载节点已不存在，请刷新后重试',
  PLOT_BRANCH_MOUNT_MISMATCH: '挂载节点不属于当前分支，请刷新后重试',
  PLOT_BRANCH_NOT_EMPTY: '分支内仍有节点或子分支，不能删除',
  PLOT_ROLLBACK_CONFIRM_REQUIRED: '回滚需要二次确认',
  PLOT_NO_STEPS: '尚无推衍步骤',
  PLOT_FORK_NOT_READY: '该分叉还没有生成结果，请等待生成完成',
  PLOT_FORK_ADOPTED: '该分叉已采纳，不能重复操作',
  PLOT_FORK_DISCARDED: '该分叉已丢弃',
  PLOT_FORK_RUNNING: '该分叉仍在生成中，请稍后',
  PLOT_FORK_NOT_PAUSED: '只有暂停中的推衍会话可以分叉',
  PLOT_FORK_NOT_AT_PAUSE: '只能在最新一步创建分叉',
  PLOT_FORK_PARENT_MISSING: '分叉的父步骤已不存在，请刷新后重试',
  PLOT_FORK_STEP_LIMIT: '该步骤的分叉数已达上限（最多 3 条）',
  PLOT_FORK_SESSION_LIMIT: '本会话的分叉数已达上限（最多 12 条）',
  PLOT_DERIVE_FORK_DISABLED: '分叉推衍功能未开启',
  PLOT_DIFF_DISABLED: '增量建树（差异合并）功能未开启',
  PLOT_DIFF_ALREADY_MERGED: '该批差异已合并，不能重复提交',
  PLOT_DIFF_ITEM_NOT_FOUND: '差异项已失效，请重新解析区间',
  PLOT_DIFF_ITEM_NOT_APPENDABLE: '只追加模式只支持新增项，修改与删除需逐条勾选',
  PLOT_DIFF_PARENT_NOT_FOUND: '新增节点的父级未被应用，请连同父级差异一起勾选',
  PLOT_DIFF_TARGET_REQUIRED: '待改 / 待删项缺少目标节点，请重新解析区间',
  PLOT_DIFF_DUPLICATE_TARGET: '多条差异指向同一节点，请只保留一项',
  PLOT_DIFF_NODE_NOT_LEAF: '只有叶子节点可以删除，请先处理其子节点',
  PLOT_DIFF_RANGE_INVALID: '章节区间无效：起始章节不能晚于结束章节',
  PLOT_DIFF_RANGE_TOO_LARGE: '章节区间过大：一次最多解析 20 章',
  PLOT_GENERATION_NOT_READY: '区间解析尚未完成，请稍后重试',
  AI_TOOL_DISABLED: '剧情推衍工具已停用，请在 Agent 管理中开启'
};

/** 把接口错误码翻译成可操作的中文提示 */
export function plotErrorMessage(cause: unknown): string {
  if (cause instanceof ApiError) {
    if (cause.code === 'PLOT_IMPORT_INVALID') {
      const reason = (cause.details as { reason?: string } | undefined)?.reason;
      const label = reason ? IMPORT_REASON_LABEL[reason] : undefined;
      return label ? `导入失败：${label}，现有剧情树未改动` : '导入失败：结构校验未通过，现有剧情树未改动';
    }
    return ERROR_LABEL[cause.code] ?? cause.message ?? '剧情操作失败';
  }
  if (cause instanceof Error && cause.message) return cause.message;
  return '剧情操作失败';
}

export const ORIGIN_LABEL: Record<PlotNodeOrigin, string> = {
  manual: '手动',
  derivation: '推衍',
  outline: '大纲',
  novel_text: '章节文本',
  import: '导入',
  template: '模板'
};

export const LINK_TYPE_LABEL: Record<PlotLink['type'], string> = {
  linear: '线性关联（必须先发生）',
  non_linear: '非线性关联（呼应）'
};

// M3c-6 T12 因果标注文案（因果链体检设计 §7.1/§7.2）
export const CAUSAL_TYPE_LABEL: Record<PlotLinkCausalType, string> = {
  cause: '导致',
  precondition: '前提',
  block: '阻断'
};

export const CAUSAL_ROLE_LABEL: Record<PlotNodeCausalRole, string> = {
  none: '无',
  cause: '前因',
  effect: '后果'
};

export const VERSION_CHANGE_LABEL: Record<PlotVersion['change_type'], string> = {
  manual: '手动',
  auto: '自动',
  rollback: '回滚'
};

// W17 T06 树可观测性文案（剧情强化设计 §四）
export const NODE_STATUS_LABEL: Record<PlotNodeStatus, string> = {
  unwritten: '未落笔',
  writing: '在写',
  written: '已落笔',
  finalized: '已定稿'
};

export const NODE_STATUS_SOURCE_LABEL: Record<PlotNodeStatusSource, string> = {
  derived: '按锚点推导',
  manual: '手动设置'
};

export const HEALTH_ISSUE_LABEL: Record<PlotHealthIssueType, string> = {
  isolated_node: '孤立节点',
  linear_broken: '线性断链',
  time_inversion: '时间倒挂',
  branch_unclosed: '分支未闭合'
};

export const HEALTH_SEVERITY_LABEL: Record<PlotHealthSeverity, string> = {
  error: '错误',
  warning: '警告',
  info: '提示'
};
