import { useCallback, useEffect, useRef, useState, type ChangeEvent, type JSX, type MouseEvent as ReactMouseEvent, type ReactNode } from 'react';
import type {
  ArchivedOwnerNode,
  PlotBranch,
  PlotBranchScope,
  PlotLink,
  PlotMountNode,
  PlotNodeOrigin,
  PlotNodeOwner,
  PlotNodeStatus,
  PlotTreeResponse,
  PlotVersion
} from '@storyforge/contracts';
import { SELECTION_COST_LABEL } from '@storyforge/contracts';
import { bindPlotNodeGranularityMenu, type GranularityMenuItem } from '../editor/commands/granularity';
import { plotClient, type PlotBranchListResult, type PlotClient } from './plot-client';
import { autoLayout, diffPositions, positionSnapshot, NODE_HEIGHT, NODE_WIDTH, ROW_GAP, type PositionUpdate } from './plot-layout';
import { PlotCanvas } from './plot-canvas';
import { readIncludeArchivedOwner, writeIncludeArchivedOwner } from './plot-archived';
import { PlotNodeList } from './plot-node-list';
import { PlotToolbar } from './plot-toolbar';
import { PlotBranchSwitcher } from './plot-branch-switcher';
import { PlotGenerationPreview } from './plot-generation-preview';
import { PlotGenerationDrafts } from './plot-generation-drafts';
import { readFeatureFlag } from '../editor/feature-flags';
import { useFeatureSettingNumber } from '../settings/feature-settings-context';
import {
  PlotStoreContext,
  emptyPlotData,
  filterPlotNodes,
  plotErrorMessage,
  subtreeIds,
  toPlotData,
  usePlotStore,
  type PlotBranchDraft,
  type PlotData,
  type PlotNodeDraft,
  type PlotNodePatch,
  type PlotStore
} from './plot-state';

interface ProviderProps {
  workId: string;
  /** 仅在进入剧情页签 / 面板时加载，避免影响正文页签的首屏请求 */
  enabled?: boolean;
  client?: PlotClient;
  children: ReactNode;
}

/** 剧情状态容器：整树加载 + 全部写操作 + 409 错误提示 */
export function PlotStoreProvider({ workId, enabled = true, client = plotClient, children }: ProviderProps): JSX.Element {
  const [data, setData] = useState<PlotData>(emptyPlotData);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const [selectedLinkId, setSelectedLinkId] = useState<string | null>(null);
  const [view, setView] = useState<'canvas' | 'list'>('canvas');
  const [includeArchivedOwner, setIncludeArchivedOwnerState] = useState(() => readIncludeArchivedOwner(workId));
  const [owners, setOwners] = useState<PlotNodeOwner[]>([]);
  const [archivedOwnerNodes, setArchivedOwnerNodes] = useState<ArchivedOwnerNode[]>([]);
  const [lastLayoutSnapshot, setLastLayoutSnapshot] = useState<PositionUpdate[] | null>(null);
  const [branches, setBranches] = useState<PlotBranch[]>([]);
  const [branchScope, setBranchScopeState] = useState<PlotBranchScope>('main');
  const [mountNode, setMountNode] = useState<PlotMountNode | null>(null);
  const [versions, setVersions] = useState<PlotVersion[]>([]);
  const [versionsLoading, setVersionsLoading] = useState(false);
  const [anchorRevision, setAnchorRevision] = useState(0);
  const dataRef = useRef(data);
  dataRef.current = data;
  const includeArchivedOwnerRef = useRef(includeArchivedOwner);
  includeArchivedOwnerRef.current = includeArchivedOwner;
  const branchScopeRef = useRef<PlotBranchScope>('main');
  const branchesRef = useRef<PlotBranch[]>(branches);
  branchesRef.current = branches;
  const loadedRef = useRef(false);

  const reload = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      // 关闭态按原签名调用，保持 M3c-1 调用形态与既有断言不变
      const withArchived = includeArchivedOwnerRef.current;
      const scope = branchScopeRef.current;
      // 非主线作用域才追加第三个参数，避免改变主线默认请求
      const response =
        scope === 'main'
          ? withArchived
            ? await client.fetchTree(workId, true)
            : await client.fetchTree(workId)
          : withArchived
            ? await client.fetchTree(workId, true, scope)
            : await client.fetchTree(workId, undefined, scope);
      setData(toPlotData(response));
      setOwners(response.owners ?? []);
      setArchivedOwnerNodes(response.archived_owner_nodes ?? []);
      setBranches(response.branches ?? []);
      setMountNode(response.mount_node ?? null);
      const nextScope = response.branch_scope ?? scope;
      branchScopeRef.current = nextScope;
      setBranchScopeState(nextScope);
      // 作用域切换后，选中项若不在当前视图内则清空，避免详情面板指向不可见节点
      setSelectedNodeId((current) =>
        current && response.nodes.some((node) => node.id === current) ? current : null
      );
      setSelectedLinkId((current) =>
        current && response.links.some((link) => link.id === current) ? current : null
      );
    } catch (cause) {
      setError(plotErrorMessage(cause));
    } finally {
      setLoading(false);
    }
  }, [client, workId]);

  // 作品切换时重新解析本地偏好（URL 深链 > localStorage > 默认 false）
  useEffect(() => {
    const next = readIncludeArchivedOwner(workId);
    includeArchivedOwnerRef.current = next;
    setIncludeArchivedOwnerState(next);
    // 作品切换回到主线作用域，避免沿用上一作品的 branch id
    branchScopeRef.current = 'main';
    setBranchScopeState('main');
    setBranches([]);
    setMountNode(null);
    setVersions([]);
    setSelectedNodeId(null);
    setSelectedLinkId(null);
    loadedRef.current = false;
  }, [workId]);

  const toggleIncludeArchivedOwner = useCallback(async (next: boolean) => {
    includeArchivedOwnerRef.current = next;
    setIncludeArchivedOwnerState(next);
    writeIncludeArchivedOwner(workId, next);
    if (!loadedRef.current) return;
    await reload();
  }, [reload, workId]);

  useEffect(() => {
    if (!enabled || loadedRef.current) return;
    loadedRef.current = true;
    void reload();
  }, [enabled, reload]);

  const run = useCallback(async <T,>(task: () => Promise<T>, after?: (result: T) => void): Promise<T | undefined> => {
    setBusy(true);
    setError('');
    try {
      const result = await task();
      after?.(result);
      return result;
    } catch (cause) {
      setError(plotErrorMessage(cause));
      return undefined;
    } finally {
      setBusy(false);
    }
  }, []);

  const replaceNode = useCallback((node: PlotData['nodes'][number]) => {
    setData((prev) => ({ ...prev, nodes: prev.nodes.map((item) => (item.id === node.id ? node : item)) }));
  }, []);

  const createTree = useCallback(async (title?: string) => {
    const result = await run(() => client.createTree(workId, title));
    if (!result) return false;
    setData(toPlotData(result));
    setOwners(result.owners ?? []);
    setArchivedOwnerNodes(result.archived_owner_nodes ?? []);
    setNotice('剧情树已创建');
    return true;
  }, [client, run, workId]);

  const addNode = useCallback(async (input: PlotNodeDraft) => {
    const maxY = dataRef.current.nodes.reduce((max, node) => Math.max(max, node.position.y), 0);
    const result = await run(() => client.createNode(workId, {
      ...input,
      position: input.position ?? { x: 60, y: dataRef.current.nodes.length === 0 ? 60 : maxY + ROW_GAP },
      origin: input.origin ?? 'manual',
      expected_version: dataRef.current.version
    }));
    if (!result) return undefined;
    setData((prev) => ({ ...prev, nodes: [...prev.nodes, result.node], version: result.version }));
    setSelectedNodeId(result.node.id);
    setNotice('节点已新增');
    return result.node;
  }, [client, run, workId]);

  const patchNode = useCallback(async (nodeId: string, patch: PlotNodePatch) => {
    const result = await run(() => client.updateNode(workId, nodeId, { ...patch, expected_version: dataRef.current.version }));
    if (!result) return false;
    replaceNode(result.node);
    setData((prev) => ({ ...prev, version: result.version }));
    return true;
  }, [client, replaceNode, run, workId]);

  // W17 T06：手改落笔状态；null 表示清除手改回到锚点推导
  const updateNodeStatus = useCallback(async (nodeId: string, status: PlotNodeStatus | null) => {
    const result = await run(() => client.updateNodeStatus(workId, nodeId, status, dataRef.current.version));
    if (!result) return false;
    replaceNode(result.node);
    setData((prev) => ({ ...prev, version: result.version }));
    setNotice(result.status.source === 'manual' ? '落笔状态已手动设置' : '落笔状态已回到锚点推导');
    return true;
  }, [client, replaceNode, run, workId]);

  const removeNode = useCallback(async (nodeId: string) => {    const result = await run(() => client.deleteNode(workId, nodeId));
    if (!result) return false;
    const removed = new Set(subtreeIds(dataRef.current.nodes, nodeId));
    setData((prev) => ({
      ...prev,
      nodes: prev.nodes.filter((node) => !removed.has(node.id)),
      links: prev.links.filter((link) => !removed.has(link.source_id) && !removed.has(link.target_id)),
      version: result.version
    }));
    setSelectedNodeId((current) => (current && removed.has(current) ? null : current));
    setOwners((prev) => prev.filter((owner) => !removed.has(owner.node_id)));
    setNotice(`已删除 ${result.deleted} 个节点`);
    return true;
  }, [client, run, workId]);

  const moveNode = useCallback(async (nodeId: string, parentId: string | null, siblingOrder?: number) => {
    const result = await run(() => client.moveNode(workId, nodeId, parentId, siblingOrder, dataRef.current.version));
    if (!result) return false;
    replaceNode(result.node);
    setData((prev) => ({ ...prev, version: result.version }));
    return true;
  }, [client, replaceNode, run, workId]);

  const assignGroup = useCallback(async (nodeId: string, groupId: string | null) => {
    const result = await run(() => client.assignGroup(workId, nodeId, groupId, dataRef.current.version));
    if (!result) return false;
    replaceNode(result.node);
    setData((prev) => ({ ...prev, version: result.version }));
    return true;
  }, [client, replaceNode, run, workId]);

  const savePositions = useCallback(async (updates: PositionUpdate[]) => {
    if (updates.length === 0) return true;
    const result = await run(() => client.updatePositions(workId, updates));
    if (!result) return false;
    const byId = new Map(updates.map((item) => [item.node_id, item]));
    setData((prev) => ({
      ...prev,
      nodes: prev.nodes.map((node) => {
        const point = byId.get(node.id);
        return point ? { ...node, position: { x: point.x, y: point.y } } : node;
      })
    }));
    return true;
  }, [client, run, workId]);

  const applyLayout = useCallback(async (positions: Record<string, { x: number; y: number }>) => {
    const snapshot = positionSnapshot(dataRef.current.nodes);
    const updates = diffPositions(dataRef.current.nodes, positions);
    if (updates.length === 0) {
      setLastLayoutSnapshot(snapshot);
      return true;
    }
    const ok = await savePositions(updates);
    if (ok) {
      setLastLayoutSnapshot(snapshot);
      setNotice('已按层级与分组重新布局，可撤销一次');
    }
    return ok;
  }, [savePositions]);

  const undoLayout = useCallback(async () => {
    if (!lastLayoutSnapshot) return;
    if (await savePositions(lastLayoutSnapshot)) {
      setLastLayoutSnapshot(null);
      setNotice('已撤销自动布局');
    }
  }, [lastLayoutSnapshot, savePositions]);

  const addLink = useCallback(async (
    sourceId: string,
    targetId: string,
    type: PlotLink['type'],
    label?: string | null,
    causalType?: PlotLink['causal_type']
  ) => {
    const result = await run(() => client.createLink(workId, {
      source_id: sourceId,
      target_id: targetId,
      type,
      label: label ?? null,
      causal_type: causalType ?? null
    }, dataRef.current.version));
    if (!result) return false;
    setData((prev) => ({ ...prev, links: [...prev.links, result.link], version: result.version }));
    return true;
  }, [client, run, workId]);

  // M3c-6 T12：修改连线因果类型 / 标签（设计 §7.1）
  const updateLink = useCallback(async (
    linkId: string,
    patch: { causal_type?: PlotLink['causal_type']; label?: string | null }
  ) => {
    const result = await run(() => client.updateLink(workId, linkId, patch, dataRef.current.version));
    if (!result) return false;
    setData((prev) => ({
      ...prev,
      links: prev.links.map((link) => (link.id === linkId ? result.link : link)),
      version: result.version
    }));
    return true;
  }, [client, run, workId]);

  const removeLink = useCallback(async (linkId: string) => {
    const result = await run(() => client.deleteLink(workId, linkId));
    if (!result) return false;
    setData((prev) => ({ ...prev, links: prev.links.filter((link) => link.id !== linkId), version: result.version }));
    setSelectedLinkId((current) => (current === linkId ? null : current));
    return true;
  }, [client, run, workId]);

  const addGroup = useCallback(async (name: string, kind: PlotStore['data']['groups'][number]['kind']) => {
    const result = await run(() => client.createGroup(workId, { name, kind }, dataRef.current.version));
    if (!result) return false;
    setData((prev) => ({ ...prev, groups: [...prev.groups, result.group], version: result.version }));
    return true;
  }, [client, run, workId]);

  const renameGroup = useCallback(async (groupId: string, name: string) => {
    const result = await run(() => client.updateGroup(workId, groupId, { name }, dataRef.current.version));
    if (!result) return false;
    setData((prev) => ({
      ...prev,
      groups: prev.groups.map((group) => (group.id === groupId ? result.group : group)),
      version: result.version
    }));
    return true;
  }, [client, run, workId]);

  const removeGroup = useCallback(async (groupId: string) => {
    const result = await run(() => client.deleteGroup(workId, groupId));
    if (!result) return false;
    setData((prev) => ({
      ...prev,
      groups: prev.groups.filter((group) => group.id !== groupId),
      nodes: prev.nodes.map((node) => (node.group_id === groupId ? { ...node, group_id: null } : node)),
      version: result.version
    }));
    setNotice('分组已删除，组内节点回到未分组');
    return true;
  }, [client, run, workId]);

  const exportJson = useCallback(async () => {
    const exported = await run(() => client.exportTree(workId));
    return exported ? JSON.stringify(exported, null, 2) : '';
  }, [client, run, workId]);

  const importJson = useCallback(async (text: string) => {
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      setError('导入失败：文件不是合法 JSON，现有剧情树未改动');
      return false;
    }
    const result = await run(() => client.importTree(workId, parsed as Parameters<PlotClient['importTree']>[1]));
    if (!result) return false;
    setData(toPlotData(result as PlotTreeResponse));
    setOwners(result.owners ?? []);
    setArchivedOwnerNodes(result.archived_owner_nodes ?? []);
    setSelectedNodeId(null);
    setNotice('剧情树已导入');
    return true;
  }, [client, run, workId]);

  const applyBranchResult = useCallback((result: PlotBranchListResult) => {
    setBranches(result.branches);
    setData((prev) => ({ ...prev, version: result.version }));
  }, []);

  const setBranchScope = useCallback(async (scope: PlotBranchScope) => {
    if (scope === branchScopeRef.current) return;
    branchScopeRef.current = scope;
    setBranchScopeState(scope);
    setSelectedNodeId(null);
    setSelectedLinkId(null);
    await reload();
  }, [reload]);

  const createBranch = useCallback(async (input: PlotBranchDraft) => {
    const name = input.name.trim();
    if (!name) return false;
    const parentBranchId =
      input.as_child && branchScopeRef.current !== 'main' ? branchScopeRef.current : null;
    const result = await run(() => client.createBranch(workId, {
      parent_node_id: input.parent_node_id,
      parent_branch_id: parentBranchId,
      name,
      expected_version: dataRef.current.version
    }));
    if (!result) return false;
    applyBranchResult(result);
    setNotice(`分支「${name}」已创建`);
    return true;
  }, [applyBranchResult, client, run, workId]);

  const renameBranch = useCallback(async (branchId: string, name: string) => {
    const trimmed = name.trim();
    if (!trimmed) return false;
    const result = await run(() => client.updateBranch(workId, branchId, {
      name: trimmed,
      expected_version: dataRef.current.version
    }));
    if (!result) return false;
    applyBranchResult(result);
    setNotice('分支已重命名');
    return true;
  }, [applyBranchResult, client, run, workId]);

  const moveBranch = useCallback(async (branchId: string, direction: -1 | 1) => {
    const current = branchesRef.current.find((branch) => branch.id === branchId);
    if (!current) return false;
    const siblings = branchesRef.current
      .filter((branch) => branch.parent_branch_id === current.parent_branch_id)
      .sort((a, b) => a.sort_order - b.sort_order || a.created_at.localeCompare(b.created_at));
    const index = siblings.findIndex((branch) => branch.id === branchId);
    const target = index + direction;
    if (index < 0 || target < 0 || target >= siblings.length) return false;
    const ordered = [...siblings];
    const moved = ordered[index]!;
    ordered[index] = ordered[target]!;
    ordered[target] = moved;
    const result = await run(() => client.reorderBranches(workId, ordered.map((branch, order) => ({
      branch_id: branch.id,
      sort_order: order
    }))));
    if (!result) return false;
    applyBranchResult(result);
    return true;
  }, [applyBranchResult, client, run, workId]);

  const loadVersions = useCallback(async () => {
    setVersionsLoading(true);
    setError('');
    try {
      const result = await client.listVersions(workId, 50);
      setVersions(result.versions);
    } catch (cause) {
      setError(plotErrorMessage(cause));
    } finally {
      setVersionsLoading(false);
    }
  }, [client, workId]);

  const saveVersion = useCallback(async (note?: string) => {
    const result = await run(() => client.createVersion(workId, note));
    if (!result) return false;
    setVersions((prev) =>
      [result.version, ...prev.filter((item) => item.id !== result.version.id)]
        .sort((a, b) => b.version_no - a.version_no)
    );
    setNotice(`版本 V${result.version.version_no} 已保存`);
    return true;
  }, [client, run, workId]);

  const diffVersion = useCallback(async (versionNo: number) => {
    return run(() => client.diffVersion(workId, versionNo, 'current'));
  }, [client, run, workId]);

  const rollbackVersion = useCallback(async (versionNo: number) => {
    const result = await run(() => client.rollbackVersion(workId, versionNo, dataRef.current.version));
    if (!result) return undefined;
    if (!result.changed) {
      setNotice(`当前结构已与版本 V${result.restored_to} 一致，未做改动`);
      return result;
    }
    // 回滚会重建整棵树：刷新当前作用域视图与版本列表，避免节点 id 残留旧数据
    await reload();
    await loadVersions();
    setNotice(
      `已回滚到版本 V${result.restored_to}：删除 ${result.removed_nodes} 个节点及其关联锚点 ${result.removed_anchors} 条，恢复 ${result.added_nodes} 个节点`
    );
    return result;
  }, [client, loadVersions, reload, run, workId]);

  const store: PlotStore = {
    workId,
    client,
    data,
    loading,
    error,
    notice,
    busy,
    selectedNodeId,
    selectedLinkId,
    view,
    branches,
    branchScope,
    mountNode,
    includeArchivedOwner,
    owners,
    archivedOwnerNodes,
    versions,
    versionsLoading,
    anchorRevision,
    notifyAnchorsChanged: () => setAnchorRevision((current) => current + 1),
    lastLayoutSnapshot,
    setError,
    setNotice,
    selectNode: (nodeId) => {
      setSelectedNodeId(nodeId);
      setSelectedLinkId(null);
    },
    selectLink: (linkId) => {
      setSelectedLinkId(linkId);
      setSelectedNodeId(null);
    },
    setView,
    setIncludeArchivedOwner: toggleIncludeArchivedOwner,
    setBranchScope,
    createBranch,
    renameBranch,
    moveBranch,
    loadVersions,
    saveVersion,
    diffVersion,
    rollbackVersion,
    reload,
    createTree,
    addNode,
    patchNode,
    updateNodeStatus,
    removeNode,
    moveNode,
    assignGroup,
    savePositions,
    applyLayout,
    undoLayout,
    addLink,
    updateLink,
    removeLink,
    addGroup,
    renameGroup,
    removeGroup,
    exportJson,
    importJson
  };

  return <PlotStoreContext.Provider value={store}>{children}</PlotStoreContext.Provider>;
}

/** 工作台中央「剧情」页签内容 */
export interface PlotWorkspaceProps {
  /** 外部定位目标：反查段落点击节点后，切到剧情页签并定位该节点 */
  focusNodeId?: string | null | undefined;
  /** W22 粒度扩展：节点右键菜单开关（宿主按 `editor.selectionGranularity || plot.nodeDraft` 组合） */
  nodeMenuEnabled?: boolean | undefined;
  /** W22 起草本章：宿主动作（未接线时菜单项禁用，不臆造链路） */
  onDraftChapter?: ((nodeId: string) => void | Promise<void>) | undefined;
}

const NODE_MENU_WIDTH = 168;
const NODE_MENU_HEIGHT = 132;
/** 剧情画布最大缩放：注册表 plot.zoom_max 的默认值，作者覆盖优先 */
const ZOOM_MAX = 2;
/** 适应视图的放大上限：只影响「适应视图」，与手动缩放上限解耦 */
const FIT_ZOOM_MAX = 1.2;

/** 剧情节点右键菜单定位：越界时收回到视口内 */
function clampNodeMenuPosition(x: number, y: number): { left: number; top: number } {
  return {
    left: Math.max(8, Math.min(x, window.innerWidth - NODE_MENU_WIDTH - 8)),
    top: Math.max(8, Math.min(y, window.innerHeight - NODE_MENU_HEIGHT - 8))
  };
}

export function PlotWorkspace({ focusNodeId, nodeMenuEnabled = false, onDraftChapter }: PlotWorkspaceProps = {}): JSX.Element {
  const store = usePlotStore();
  // W28 P1：画布最大缩放读运行时生效值（作者覆盖优先，未覆盖用注册表默认 2 倍）
  const zoomMax = useFeatureSettingNumber('plot.zoom_max', ZOOM_MAX);
  const [search, setSearch] = useState('');
  const [originFilter, setOriginFilter] = useState<PlotNodeOrigin | 'all'>('all');
  const [groupFilter, setGroupFilter] = useState<string>('all');
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 40, y: 40 });
  const [linking, setLinking] = useState(false);
  const [generating, setGenerating] = useState(false);
  // D-4=A（T3.2）：草稿抽屉入口随 plot.generationDrafts 开关，关闭时不渲染入口、零请求
  const [draftsEnabled] = useState<boolean>(() => readFeatureFlag('plot.generationDrafts'));
  const [draftsOpen, setDraftsOpen] = useState(false);
  const [linkSourceId, setLinkSourceId] = useState<string | null>(null);
  const [linkType, setLinkType] = useState<PlotLink['type']>('linear');
  const [pendingDeleteId, setPendingDeleteId] = useState<string | null>(null);
  const [pendingImport, setPendingImport] = useState<string | null>(null);
  // W22 节点右键菜单（粒度注册表 plotNode 组）
  const [nodeMenu, setNodeMenu] = useState<{
    left: number;
    top: number;
    nodeId: string;
    items: readonly GranularityMenuItem[];
  } | null>(null);
  const [draftingNodeId, setDraftingNodeId] = useState<string | null>(null);
  // M3c-6 T12：只看因果 —— 隐藏未标注因果类型的连线（设计 §7.3）
  const [causalOnly, setCausalOnly] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const viewportRef = useRef<HTMLDivElement>(null);

  const filtered = filterPlotNodes(store.data.nodes, search, { origin: originFilter, groupId: groupFilter });
  const highlightIds = new Set(search.trim() ? filtered.map((node) => node.id) : []);
  const visibleLinks = causalOnly
    ? store.data.links.filter((link) => Boolean(link.causal_type))
    : store.data.links;
  const linkSource = store.data.nodes.find((node) => node.id === linkSourceId) ?? null;
  const selectedNode = store.data.nodes.find((node) => node.id === store.selectedNodeId) ?? null;

  function handleSelect(nodeId: string) {
    if (linking) {
      if (!linkSourceId) {
        setLinkSourceId(nodeId);
        return;
      }
      if (linkSourceId !== nodeId) {
        void store.addLink(linkSourceId, nodeId, linkType).then((ok) => {
          if (ok) store.setNotice('关联已建立');
          setLinking(false);
          setLinkSourceId(null);
        });
      }
      return;
    }
    store.selectNode(nodeId);
  }

  function focusNode(nodeId: string) {
    store.selectNode(nodeId);
    const node = store.data.nodes.find((item) => item.id === nodeId);
    const element = viewportRef.current;
    if (!node || !element) return;
    const width = element.clientWidth || 800;
    const height = element.clientHeight || 600;
    setPan({
      x: width / 2 - (node.position.x + NODE_WIDTH / 2) * zoom,
      y: height / 2 - (node.position.y + NODE_HEIGHT / 2) * zoom
    });
  }

  // 外部定位（T15 反查落点）：等树加载到含目标节点后再选中并居中
  useEffect(() => {
    if (!focusNodeId) return;
    if (!store.data.nodes.some((node) => node.id === focusNodeId)) return;
    focusNode(focusNodeId);
    // focusNode 依赖当前 zoom；目标或树数据变化才重新定位，避免每次渲染都重置视口
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusNodeId, store.data.nodes]);

  // 节点右键菜单：点击菜单外关闭（与章节树右键菜单同一交互）
  useEffect(() => {
    if (!nodeMenu) return;
    const onDown = (event: MouseEvent): void => {
      const target = event.target;
      if (target instanceof Element && target.closest('.plot-node-menu')) return;
      setNodeMenu(null);
    };
    window.document.addEventListener('mousedown', onDown, true);
    return () => window.document.removeEventListener('mousedown', onDown, true);
  }, [nodeMenu]);

  async function runDraftChapter(nodeId: string): Promise<void> {
    if (!onDraftChapter || draftingNodeId) return;
    setDraftingNodeId(nodeId);
    store.setError('');
    try {
      await onDraftChapter(nodeId);
      store.setNotice('起草任务已创建，结果将进入修订集');
    } catch (cause) {
      store.setError(plotErrorMessage(cause));
    } finally {
      setDraftingNodeId(null);
    }
  }

  /** 打开节点右键菜单：命令组来自统一粒度注册表（plotNode），脚本只做宿主注入 */
  function openNodeMenu(nodeId: string, event: ReactMouseEvent<HTMLElement>): void {
    if (!nodeMenuEnabled) return;
    const node = store.data.nodes.find((item) => item.id === nodeId);
    if (!node) return;
    event.preventDefault();
    const { left, top } = clampNodeMenuPosition(event.clientX, event.clientY);
    const items = bindPlotNodeGranularityMenu(
      {
        startDerivation: (id) => {
          store.selectNode(id);
          store.setNotice(`已将「${node.title}」设为推衍起点`);
        },
        draftChapter: onDraftChapter
          ? (id) => { void runDraftChapter(id); }
          : undefined,
        viewAnchors: (id) => {
          store.selectNode(id);
          store.setNotice('已在检查器展示节点关联段落');
        }
      },
      nodeId
    );
    setNodeMenu({ left, top, nodeId, items });
  }

  function fitView() {
    if (store.data.nodes.length === 0) return;
    const xs = store.data.nodes.map((node) => node.position.x);
    const ys = store.data.nodes.map((node) => node.position.y);
    const minX = Math.min(...xs);
    const minY = Math.min(...ys);
    const boundsWidth = Math.max(...xs) + NODE_WIDTH - minX;
    const boundsHeight = Math.max(...ys) + NODE_HEIGHT - minY;
    const element = viewportRef.current;
    const width = element?.clientWidth || 900;
    const height = element?.clientHeight || 600;
    const nextZoom = Math.max(0.25, Math.min(FIT_ZOOM_MAX, zoomMax, Math.min((width - 80) / boundsWidth, (height - 80) / boundsHeight)));
    setZoom(nextZoom);
    setPan({ x: (width - boundsWidth * nextZoom) / 2 - minX * nextZoom, y: (height - boundsHeight * nextZoom) / 2 - minY * nextZoom });
  }

  function handleZoom(direction: 1 | -1) {
    setZoom((current) => Math.max(0.25, Math.min(zoomMax, Number((current + direction * 0.1).toFixed(2)))));
  }

  function handleExport() {
    void store.exportJson().then((json) => {
      if (!json || typeof URL.createObjectURL !== 'function') return;
      const blob = new Blob([json], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = `plot-tree-${Date.now()}.json`;
      anchor.click();
      URL.revokeObjectURL(url);
    });
  }

  function handleImportFile(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    void file.text().then((text) => {
      // 先做 JSON 语法校验，避免把损坏文件带进覆盖确认流程
      try { JSON.parse(text); } catch {
        store.setError('导入失败：文件不是合法 JSON，现有剧情树未改动');
        return;
      }
      setPendingImport(text);
    });
  }

  const pendingDelete = store.data.nodes.find((node) => node.id === pendingDeleteId) ?? null;
  const pendingDeleteCount = pendingDelete ? subtreeIds(store.data.nodes, pendingDelete.id).length : 0;

  if (!store.data.tree && !store.loading) {
    return (
      <section className="plot-workspace" aria-label="剧情">
        <div className="plot-empty">
          <h2>剧情</h2>
          <p>还没有剧情树。可以先建一棵空树手动搭建，或导入已有的 JSON 结构。</p>
          <div className="plot-form-actions">
            <button type="button" disabled={store.busy} onClick={() => void store.createTree()}>新建空树</button>
            <button type="button" disabled={store.busy} onClick={() => fileRef.current?.click()}>导入 JSON</button>
          </div>
          {pendingImport ? (
            <div className="plot-confirm" role="alertdialog" aria-label="确认导入">
              <p>导入将覆盖当前剧情树，确认继续？</p>
              <div className="plot-form-actions">
                <button type="button" onClick={() => {
                  void store.importJson(pendingImport).then(() => setPendingImport(null));
                }}>确认导入</button>
                <button type="button" onClick={() => setPendingImport(null)}>取消</button>
              </div>
            </div>
          ) : null}
          {store.error ? <p className="plot-error" role="alert">{store.error}</p> : null}
        </div>
        <input ref={fileRef} type="file" accept="application/json,.json" hidden onChange={handleImportFile} />
      </section>
    );
  }

  return (
    <section className="plot-workspace" aria-label="剧情">
      <PlotToolbar
        view={store.view}
        onView={store.setView}
        zoom={zoom}
        onZoomIn={() => handleZoom(1)}
        onZoomOut={() => handleZoom(-1)}
        onFit={fitView}
        onReset={() => { setZoom(1); setPan({ x: 40, y: 40 }); }}
        search={search}
        onSearch={setSearch}
        originFilter={originFilter}
        onOriginFilter={setOriginFilter}
        groupFilter={groupFilter}
        onGroupFilter={setGroupFilter}
        groups={store.data.groups}
        resultCount={filtered.length}
        onAddNode={() => void store.addNode({ title: '新节点' })}
        onAddLink={() => {
          setLinking((current) => !current);
          setLinkSourceId(null);
        }}
        linking={linking}
        onAutoLayout={() => void store.applyLayout(autoLayout(store.data.nodes, store.data.groups))}
        canUndoLayout={store.lastLayoutSnapshot !== null}
        onUndoLayout={() => void store.undoLayout()}
        onExport={handleExport}
        onImport={() => fileRef.current?.click()}
        onGenerate={() => setGenerating(true)}
        onOpenDrafts={draftsEnabled ? () => setDraftsOpen(true) : undefined}
        includeArchivedOwner={store.includeArchivedOwner}
        onIncludeArchivedOwner={(next) => void store.setIncludeArchivedOwner(next)}
        causalOnly={causalOnly}
        onCausalOnly={setCausalOnly}
        busy={store.busy}
      />
      <PlotBranchSwitcher
        branches={store.branches}
        scope={store.branchScope}
        mountNode={store.mountNode}
        selectedNode={selectedNode}
        busy={store.busy}
        onSwitch={(scope) => void store.setBranchScope(scope)}
        onCreate={store.createBranch}
        onRename={store.renameBranch}
        onMove={store.moveBranch}
      />
      <input ref={fileRef} type="file" accept="application/json,.json" hidden onChange={handleImportFile} />

      {draftsOpen && draftsEnabled ? (
        <PlotGenerationDrafts
          workId={store.workId}
          client={store.client}
          onClose={() => setDraftsOpen(false)}
        />
      ) : null}

      {pendingImport ? (
        <div className="plot-confirm" role="alertdialog" aria-label="确认导入">
          <p>导入将覆盖当前剧情树，确认继续？</p>
          <div className="plot-form-actions">
            <button type="button" onClick={() => {
              void store.importJson(pendingImport).then(() => setPendingImport(null));
            }}>确认导入</button>
            <button type="button" onClick={() => setPendingImport(null)}>取消</button>
          </div>
        </div>
      ) : null}

      {pendingDelete ? (
        <div className="plot-confirm" role="alertdialog" aria-label="确认删除节点">
          <p>删除「{pendingDelete.title}」将同时删除 {pendingDeleteCount} 个节点及其相关关联，确认继续？</p>
          <div className="plot-form-actions">
            <button type="button" className="plot-danger" onClick={() => {
              void store.removeNode(pendingDelete.id);
              setPendingDeleteId(null);
            }}>确认删除</button>
            <button type="button" onClick={() => setPendingDeleteId(null)}>取消</button>
          </div>
        </div>
      ) : null}

      {linking ? (
        <div className="plot-link-bar" role="status">
          <span>{linkSource ? `起点：${linkSource.title}，点击目标节点完成连线` : '点击起始节点'}</span>
          <label>
            类型
            <select value={linkType} onChange={(event) => setLinkType(event.target.value as PlotLink['type'])}>
              <option value="linear">线性（必须先发生）</option>
              <option value="non_linear">非线性（呼应）</option>
            </select>
          </label>
          <button type="button" onClick={() => { setLinking(false); setLinkSourceId(null); }}>取消</button>
        </div>
      ) : null}

      {store.loading ? <p className="plot-hint" role="status">正在加载剧情树…</p> : null}
      {store.error ? <p className="plot-error" role="alert">{store.error}</p> : null}
      {store.notice ? <p className="plot-notice" role="status">{store.notice}</p> : null}

      {generating ? (
        <PlotGenerationPreview workId={store.workId} onClose={() => setGenerating(false)} />
      ) : (
      <div className="plot-viewport" ref={viewportRef}>
        {store.view === 'canvas' ? (
          <PlotCanvas
            nodes={store.data.nodes}
            links={visibleLinks}
            groups={store.data.groups}
            archivedNodes={store.archivedOwnerNodes}
            selectedNodeId={store.selectedNodeId}
            selectedLinkId={store.selectedLinkId}
            highlightIds={highlightIds}
            zoom={zoom}
            pan={pan}
            onSelectNode={handleSelect}
            onSelectLink={store.selectLink}
            onDeleteNode={setPendingDeleteId}
            onMove={(updates) => void store.savePositions(updates)}
            onZoom={handleZoom}
            onNodeContextMenu={nodeMenuEnabled ? (node, event) => openNodeMenu(node.id, event) : undefined}
          />
        ) : (
          <PlotNodeList
            nodes={filtered}
            selectedNodeId={store.selectedNodeId}
            onSelect={focusNode}
            onDelete={setPendingDeleteId}
            archivedNodeIds={store.archivedOwnerNodes.map((node) => node.node_id)}
            onNodeContextMenu={nodeMenuEnabled ? (nodeId, event) => openNodeMenu(nodeId, event) : undefined}
          />
        )}
      </div>
      )}
      {nodeMenu ? (
        <div className="plot-node-menu" role="menu" aria-label="剧情节点操作"
          style={{ left: nodeMenu.left, top: nodeMenu.top }}>
          {nodeMenu.items.map((item) => (
            <button
              type="button"
              key={item.id}
              role="menuitem"
              disabled={item.disabled || draftingNodeId === nodeMenu.nodeId}
              aria-label={item.cost ? `${item.label}（预计耗时${SELECTION_COST_LABEL[item.cost]}）` : item.label}
              onClick={() => {
                setNodeMenu(null);
                void item.run();
              }}
            >
              {item.label}
              <span className="plot-node-menu-cost" aria-hidden="true">{SELECTION_COST_LABEL[item.cost]}</span>
            </button>
          ))}
        </div>
      ) : null}
    </section>
  );
}
