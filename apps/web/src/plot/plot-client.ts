import { z } from 'zod';
import {
  adoptPlotForkRequestSchema,
  adoptPlotForkResponseSchema,
  aiTaskSchema,
  assignPlotNodeGroupRequestSchema,
  characterStatusSchema,
  commitPlotGenerationRequestSchema,
  confirmDerivationCandidateRequestSchema,
  createDerivationCandidateRequestSchema,
  createDerivationSessionRequestSchema,
  createPlotBranchRequestSchema,
  createPlotForksRequestSchema,
  createPlotGenerationDiffRequestSchema,
  createPlotGenerationRequestSchema,
  createPlotGroupRequestSchema,
  createPlotLinkRequestSchema,
  createPlotNodeRequestSchema,
  createPlotNodeDraftRequestSchema,
  createPlotTextAnchorRequestSchema,
  createPlotTreeRequestSchema,
  createPlotVersionRequestSchema,
  derivationCandidateSchema,
  derivationSessionSchema,
  derivationStepSchema,
  exportPlotTreeSchema,
  importPlotTreeRequestSchema,
  mergePlotGenerationDiffRequestSchema,
  mergePlotGenerationDiffResponseSchema,
  movePlotNodeRequestSchema,
  plotAnchorStatusSchema,
  plotBranchSchema,
  plotDeriveForkSchema,
  plotForkCompareResponseSchema,
  plotGenerationDiffSchema,
  plotGenerationDraftSchema,
  plotGenerationListQuerySchema,
  plotGenerationListResponseSchema,
  plotTemplateCommitResponseSchema,
  plotTemplateDraftSchema,
  plotTemplatePreviewRequestSchema,
  plotGroupSchema,
  plotLinkSchema,
  plotNodeSchema,
  plotNodeDraftSchema,
  plotTextAnchorSchema,
  plotTreeResponseSchema,
  plotTreeSchema,
  plotVersionDiffSchema,
  plotVersionSchema,
  plotWorkHealthResponseSchema,
  plotCausalCheckupResponseSchema,
  reorderPlotBranchesRequestSchema,
  rollbackPlotVersionRequestSchema,
  updateDerivationSessionRequestSchema,
  updateDerivationStepRequestSchema,
  updatePlotBranchRequestSchema,
  updatePlotGenerationDraftRequestSchema,
  updatePlotGroupRequestSchema,
  updatePlotLinkRequestSchema,
  updatePlotNodeRequestSchema,
  updatePlotNodeStatusRequestSchema,
  updatePlotNodeStatusResponseSchema,
  updatePlotPositionsRequestSchema,
  updatePlotTreeRequestSchema,
  type PlotCausalCheckupResponse,
  type PlotBranch,
  type MergePlotGenerationDiffResponse,
  type PlotBranchScope,
  type PlotGenerationDiff,
  type PlotGenerationDraft,
  type PlotGenerationListResponse,
  type PlotGenerationStatus,
  type PlotGroup,
  type PlotLink,
  type PlotNode,
  type PlotNodeDraft,
  type PlotNodeStatus,
  type PlotTextAnchor,
  type PlotTree,
  type PlotTreeDraftPayload,
  type PlotTreeResponse,
  type PlotVersion,
  type PlotVersionDiff,
  type PlotWorkHealthResponse,
  type UpdatePlotNodeStatusResponse
} from '@storyforge/contracts';
import { apiRequest } from '../api/client';

// 剧情树 / 推衍全部 API 调用，复用 apiRequest（CSRF、错误包络、Zod 输出校验）

const part = encodeURIComponent;
const json = (method: string, body: unknown): RequestInit => ({ method, body: JSON.stringify(body) });
const root = (workId: string): string => `/api/v1/works/${part(workId)}/plot-tree`;

const nodeResultSchema = z.object({ node: plotNodeSchema, version: z.number().int() });
const deleteNodeResultSchema = z.object({ deleted: z.number().int().nonnegative(), version: z.number().int() });
const positionsResultSchema = z.object({ updated: z.number().int().nonnegative() });
const linkResultSchema = z.object({ link: plotLinkSchema, version: z.number().int() });
const groupResultSchema = z.object({ group: plotGroupSchema, version: z.number().int() });
const versionResultSchema = z.object({ version: z.number().int() });
const branchListResultSchema = z.object({
  branches: z.array(plotBranchSchema),
  version: z.number().int(),
  createdId: z.string().uuid().optional()
});
const sessionResultSchema = z.object({ session: derivationSessionSchema });
const derivationDetailSchema = z.object({
  session: derivationSessionSchema,
  steps: z.array(derivationStepSchema),
  candidates: z.array(derivationCandidateSchema)
});
const stepTaskResultSchema = z.object({ task: aiTaskSchema, session: derivationSessionSchema });
const stepResultSchema = z.object({ step: derivationStepSchema });
const candidateResultSchema = z.object({ candidate: derivationCandidateSchema });
const confirmResultSchema = z.object({ nodes: z.array(plotNodeSchema), version: z.number().int() });
// W17 分叉推衍（D-2=B 最小入口）：创建/续推/丢弃返回单条，列表走 compare 端点
const forkListResultSchema = z.object({ forks: z.array(plotDeriveForkSchema) });
const forkResultSchema = z.object({ fork: plotDeriveForkSchema });
const generationDraftResultSchema = z.object({ draft: plotGenerationDraftSchema });
const templateDraftResultSchema = z.object({ draft: plotTemplateDraftSchema });
const generationCommitResultSchema = z.object({ draft: plotGenerationDraftSchema, version: z.number().int() });
const versionListResultSchema = z.object({ versions: z.array(plotVersionSchema) });
const versionCreateResultSchema = z.object({ version: plotVersionSchema });
const rollbackResultSchema = z.object({
  changed: z.boolean(),
  restored_to: z.number().int().positive(),
  new_version_no: z.number().int().positive().nullable(),
  removed_nodes: z.number().int().nonnegative(),
  added_nodes: z.number().int().nonnegative(),
  removed_anchors: z.number().int().nonnegative()
});
// 建议参与角色（T07 端点响应）：归属优先、一跳关系在后，归档角色不自动带入
const rosterSuggestionSchema = z.object({
  character_id: z.string().uuid(),
  name: z.string(),
  one_line: z.string(),
  status: characterStatusSchema,
  relation_label: z.string().nullable(),
  is_exclusive: z.boolean(),
  source: z.literal('roster')
});
const rosterSuggestionListSchema = z.object({ characters: z.array(rosterSuggestionSchema) });
// 正文锚点（T15）：列表/建立/校验/解除 + 章节反查
const anchorListResultSchema = z.object({ anchors: z.array(plotTextAnchorSchema) });
const anchorCreateResultSchema = z.object({ anchor: plotTextAnchorSchema, created: z.boolean() });
const anchorDeleteResultSchema = z.object({ deleted: z.boolean() });
const chapterPlotNodeRefSchema = z.object({
  paragraph_pid: z.string(),
  excerpt: z.string(),
  status: plotAnchorStatusSchema,
  nodes: z.array(z.object({ node_id: z.string().uuid(), title: z.string() }))
});
const chapterPlotNodeRefsSchema = z.object({
  chapter_id: z.string().uuid(),
  refs: z.array(chapterPlotNodeRefSchema)
});

export interface CommitGenerationInput {
  mode: 'replace' | 'append';
  parent_node_id?: string | null | undefined;
  confirm_overwrite: boolean;
}

/** D-4=A（T3.2）：草稿列表分页入参；status 多值在客户端拼成逗号串并复用契约校验 */
export interface PlotGenerationListInput {
  status?: PlotGenerationStatus[] | undefined;
  page?: number | undefined;
  page_size?: number | undefined;
}

/** 草稿列表默认每页条数：与契约 `page_size` 缺省值一致（1 / 20） */
export const PLOT_GENERATION_LIST_PAGE_SIZE = 20;

export type PlotNodeResult = { node: PlotNode; version: number };
export type PlotBranchListResult = { branches: PlotBranch[]; version: number; createdId?: string | undefined };
export type PlotRollbackOutcome = z.output<typeof rollbackResultSchema>;
export type PlotRosterSuggestion = z.output<typeof rosterSuggestionSchema>;
export type PlotChapterPlotNodeRef = z.output<typeof chapterPlotNodeRefSchema>;
export type PlotChapterPlotNodeRefs = z.output<typeof chapterPlotNodeRefsSchema>;
export type PlotSessionDetail = {
  session: z.output<typeof derivationSessionSchema>;
  steps: Array<z.output<typeof derivationStepSchema>>;
  candidates: Array<z.output<typeof derivationCandidateSchema>>;
};
export type PlotDeriveFork = z.output<typeof plotDeriveForkSchema>;
export type PlotForkCompareResult = z.output<typeof plotForkCompareResponseSchema>;
export type PlotForkAdoptResult = z.output<typeof adoptPlotForkResponseSchema>;
export type PlotForkCreateResult = { forks: PlotDeriveFork[] };

export interface PlotClient {
  /** 读取整树；includeArchivedOwner 沿用旧签名，branch 省略即主线作用域 */
  fetchTree(workId: string, includeArchivedOwner?: boolean, branch?: PlotBranchScope): Promise<PlotTreeResponse>;
  createTree(workId: string, title?: string): Promise<PlotTreeResponse>;
  updateTree(workId: string, title: string, expectedVersion?: number): Promise<PlotTree>;
  createNode(workId: string, input: z.input<typeof createPlotNodeRequestSchema>): Promise<PlotNodeResult>;
  updateNode(
    workId: string,
    nodeId: string,
    patch: z.input<typeof updatePlotNodeRequestSchema>,
    expectedVersion?: number
  ): Promise<PlotNodeResult>;
  deleteNode(workId: string, nodeId: string): Promise<{ deleted: number; version: number }>;
  moveNode(
    workId: string,
    nodeId: string,
    parentId: string | null,
    siblingOrder?: number,
    expectedVersion?: number
  ): Promise<PlotNodeResult>;
  assignGroup(
    workId: string,
    nodeId: string,
    groupId: string | null,
    expectedVersion?: number
  ): Promise<PlotNodeResult>;
  updatePositions(workId: string, positions: Array<{ node_id: string; x: number; y: number }>): Promise<{ updated: number }>;
  createLink(
    workId: string,
    input: z.input<typeof createPlotLinkRequestSchema>,
    expectedVersion?: number
  ): Promise<{ link: PlotLink; version: number }>;
  /** M3c-6 T12：修改连线因果类型或标签 */
  updateLink(
    workId: string,
    linkId: string,
    patch: z.input<typeof updatePlotLinkRequestSchema>,
    expectedVersion?: number
  ): Promise<{ link: PlotLink; version: number }>;
  /** M3c-6 T12：因果体检（branchId 省略覆盖全部分支） */
  causalCheckup(workId: string, branchId?: string): Promise<PlotCausalCheckupResponse>;
  deleteLink(workId: string, linkId: string): Promise<{ version: number }>;
  createGroup(
    workId: string,
    input: z.input<typeof createPlotGroupRequestSchema>,
    expectedVersion?: number
  ): Promise<{ group: PlotGroup; version: number }>;
  updateGroup(
    workId: string,
    groupId: string,
    patch: z.input<typeof updatePlotGroupRequestSchema>,
    expectedVersion?: number
  ): Promise<{ group: PlotGroup; version: number }>;
  deleteGroup(workId: string, groupId: string): Promise<{ version: number }>;
  exportTree(workId: string): Promise<z.output<typeof exportPlotTreeSchema>>;
  importTree(workId: string, input: z.input<typeof importPlotTreeRequestSchema>): Promise<PlotTreeResponse>;
  createBranch(
    workId: string,
    input: z.input<typeof createPlotBranchRequestSchema>
  ): Promise<PlotBranchListResult>;
  updateBranch(
    workId: string,
    branchId: string,
    patch: z.input<typeof updatePlotBranchRequestSchema>
  ): Promise<PlotBranchListResult>;
  deleteBranch(workId: string, branchId: string): Promise<PlotBranchListResult>;
  reorderBranches(
    workId: string,
    branches: Array<{ branch_id: string; sort_order: number }>
  ): Promise<PlotBranchListResult>;
  /** 版本列表：按版本号倒序，不含快照 */
  listVersions(workId: string, limit?: number): Promise<{ versions: PlotVersion[] }>;
  /** 手动保存版本：只填备注，快照由服务端生成 */
  createVersion(workId: string, note?: string): Promise<{ version: PlotVersion }>;
  /** 与当前结构（默认）或指定版本对比 */
  diffVersion(workId: string, versionNo: number, against?: 'current' | number): Promise<PlotVersionDiff>;
  /** 回滚到指定版本：内部强制 confirm=true */
  rollbackVersion(workId: string, versionNo: number, expectedVersion?: number): Promise<PlotRollbackOutcome>;
  /** 建议参与角色：节点归属 + 一跳关系，上限 6 */
  suggestDerivationCharacters(
    workId: string,
    nodeId: string,
    limit?: number
  ): Promise<{ characters: PlotRosterSuggestion[] }>;
  /** 列出节点关联段落（服务端触发惰性校验） */
  listAnchors(workId: string, nodeId: string): Promise<{ anchors: PlotTextAnchor[] }>;
  /** 建立关联（重复关联幂等） */
  createAnchor(
    workId: string,
    nodeId: string,
    input: z.input<typeof createPlotTextAnchorRequestSchema>
  ): Promise<{ anchor: PlotTextAnchor; created: boolean }>;
  /** 手动重新校验关联（清缓存后重新判定） */
  validateAnchors(workId: string, nodeId: string): Promise<{ anchors: PlotTextAnchor[] }>;
  /** 解除关联（只删锚点，不动正文与节点） */
  deleteAnchor(workId: string, nodeId: string, anchorId: string): Promise<{ deleted: boolean }>;
  /** 章节反查：该章各段落被哪些剧情节点引用 */
  listChapterRefs(workId: string, chapterId: string): Promise<PlotChapterPlotNodeRefs>;
  /** W17 T08 节点到正文：按节点上下文起草本章（结果只进修订集） */
  createNodeDraft(
    workId: string,
    nodeId: string,
    input: z.input<typeof createPlotNodeDraftRequestSchema>
  ): Promise<{ draft: PlotNodeDraft }>;
  /** W17 T06：树可观测性体检清单（refresh 绕过 5 分钟缓存） */
  workHealth(workId: string, refresh?: boolean): Promise<PlotWorkHealthResponse>;
  /** W17 T06：手改落笔状态；status 传 null 清除手改、回到锚点推导 */
  updateNodeStatus(
    workId: string,
    nodeId: string,
    status: PlotNodeStatus | null,
    expectedVersion?: number
  ): Promise<UpdatePlotNodeStatusResponse>;
  // M3c-6 T19：模板草稿（节拍表落树）
  previewTemplateDraft(
    workId: string,
    input: z.input<typeof plotTemplatePreviewRequestSchema>
  ): Promise<{ draft: z.output<typeof plotTemplateDraftSchema> }>;
  getTemplateDraft(workId: string, draftId: string): Promise<{ draft: z.output<typeof plotTemplateDraftSchema> }>;
  commitTemplateDraft(workId: string, draftId: string): Promise<z.output<typeof plotTemplateCommitResponseSchema>>;
  discardTemplateDraft(workId: string, draftId: string): Promise<{ draft: z.output<typeof plotTemplateDraftSchema> }>;
  createDerivation(
    workId: string,
    input: z.input<typeof createDerivationSessionRequestSchema>
  ): Promise<{ session: z.output<typeof derivationSessionSchema> }>;
  getDerivation(workId: string, sessionId: string): Promise<PlotSessionDetail>;
  updateDerivation(
    workId: string,
    sessionId: string,
    patch: z.input<typeof updateDerivationSessionRequestSchema>
  ): Promise<{ session: z.output<typeof derivationSessionSchema> }>;
  generateStep(
    workId: string,
    sessionId: string
  ): Promise<{ task: z.output<typeof aiTaskSchema>; session: z.output<typeof derivationSessionSchema> }>;
  updateStep(
    workId: string,
    sessionId: string,
    stepNo: number,
    patch: z.input<typeof updateDerivationStepRequestSchema>
  ): Promise<{ step: z.output<typeof derivationStepSchema> }>;
  createCandidate(
    workId: string,
    sessionId: string,
    input: z.input<typeof createDerivationCandidateRequestSchema>
  ): Promise<{ candidate: z.output<typeof derivationCandidateSchema> }>;
  confirmCandidate(
    workId: string,
    sessionId: string,
    candidateId: string,
    expectedVersion?: number
  ): Promise<{ nodes: PlotNode[]; version: number }>;
  rejectCandidate(
    workId: string,
    sessionId: string,
    candidateId: string
  ): Promise<{ candidate: z.output<typeof derivationCandidateSchema> }>;
  /** W17 分叉推衍（D-2=B）：在暂停点最新步骤创建 2–3 条分叉 */
  createForks(
    workId: string,
    sessionId: string,
    input: z.input<typeof createPlotForksRequestSchema>
  ): Promise<PlotForkCreateResult>;
  /** W17 分叉推衍：会话内全部分叉（含已采纳/已丢弃的只读记录） */
  compareForks(workId: string, sessionId: string): Promise<PlotForkCompareResult>;
  /** W17 分叉推衍：采纳一条分叉到主树或剧情分支 */
  adoptFork(
    workId: string,
    forkId: string,
    input: z.input<typeof adoptPlotForkRequestSchema>
  ): Promise<PlotForkAdoptResult>;
  /** W17 分叉推衍：丢弃未采纳分叉（只置只读状态，不写主树） */
  discardFork(workId: string, forkId: string): Promise<{ fork: PlotDeriveFork }>;
  createGeneration(
    workId: string,
    input: z.input<typeof createPlotGenerationRequestSchema>
  ): Promise<{ draft: PlotGenerationDraft }>;
  getGeneration(workId: string, draftId: string): Promise<{ draft: PlotGenerationDraft }>;
  updateGeneration(
    workId: string,
    draftId: string,
    payload: PlotTreeDraftPayload
  ): Promise<{ draft: PlotGenerationDraft }>;
  commitGeneration(
    workId: string,
    draftId: string,
    input: CommitGenerationInput
  ): Promise<{ draft: PlotGenerationDraft; version: number }>;
  discardGeneration(workId: string, draftId: string): Promise<{ draft: PlotGenerationDraft }>;
  /** D-4=A（T3.2）：草稿列表，服务端 created_at 倒序 + page / page_size 分页 */
  listGenerations(workId: string, input?: PlotGenerationListInput): Promise<PlotGenerationListResponse>;
  /** W17 T04：按章节区间重新解析，产出新增 / 修改 / 待删三类差异（草稿 status 为 pending） */
  createDiff(
    workId: string,
    input: z.input<typeof createPlotGenerationDiffRequestSchema>
  ): Promise<{ draft: PlotGenerationDraft }>;
  /** W17 T04：差异预览；解析未完成时服务端返回 PLOT_GENERATION_NOT_READY */
  getDiff(workId: string, draftId: string): Promise<PlotGenerationDiff>;
  /** W17 T05：按勾选项逐条合并；合并前服务端在同一事务内存版，响应带 pre_merge_version 供撤销 */
  mergeDiff(
    workId: string,
    draftId: string,
    input: z.input<typeof mergePlotGenerationDiffRequestSchema>
  ): Promise<MergePlotGenerationDiffResponse>;
}

export const plotClient: PlotClient = {
  fetchTree(workId, includeArchivedOwner, branch) {
    // 默认不带查询参数，保持 M3c-1 响应与既有调用完全一致
    const query = new URLSearchParams();
    if (includeArchivedOwner !== undefined) {
      query.set('includeArchivedOwner', includeArchivedOwner ? 'true' : 'false');
    }
    if (branch !== undefined && branch !== 'main') query.set('branch', branch);
    const search = query.size > 0 ? `?${query.toString()}` : '';
    return apiRequest(`${root(workId)}${search}`, plotTreeResponseSchema);
  },
  createTree(workId, title) {
    return apiRequest(root(workId), plotTreeResponseSchema, json('POST', createPlotTreeRequestSchema.parse({ title })));
  },
  updateTree(workId, title, expectedVersion) {
    return apiRequest(root(workId), plotTreeSchema, json('PATCH', updatePlotTreeRequestSchema.parse({
      title, expected_version: expectedVersion
    })));
  },
  createNode(workId, input) {
    return apiRequest(`${root(workId)}/nodes`, nodeResultSchema, json('POST', createPlotNodeRequestSchema.parse(input)));
  },
  updateNode(workId, nodeId, patch, expectedVersion) {
    return apiRequest(`${root(workId)}/nodes/${part(nodeId)}`, nodeResultSchema, json('PATCH', updatePlotNodeRequestSchema.parse({
      ...patch, expected_version: expectedVersion
    })));
  },
  deleteNode(workId, nodeId) {
    return apiRequest(`${root(workId)}/nodes/${part(nodeId)}`, deleteNodeResultSchema, { method: 'DELETE' });
  },
  moveNode(workId, nodeId, parentId, siblingOrder, expectedVersion) {
    return apiRequest(`${root(workId)}/nodes/${part(nodeId)}/parent`, nodeResultSchema, json('PATCH', movePlotNodeRequestSchema.parse({
      parent_id: parentId, sibling_order: siblingOrder, expected_version: expectedVersion
    })));
  },
  assignGroup(workId, nodeId, groupId, expectedVersion) {
    return apiRequest(`${root(workId)}/nodes/${part(nodeId)}/group`, nodeResultSchema, json('PATCH', assignPlotNodeGroupRequestSchema.parse({
      group_id: groupId, expected_version: expectedVersion
    })));
  },
  updatePositions(workId, positions) {
    return apiRequest(`${root(workId)}/positions`, positionsResultSchema, json('PUT', updatePlotPositionsRequestSchema.parse({ positions })));
  },
  createLink(workId, input, expectedVersion) {
    return apiRequest(`${root(workId)}/links`, linkResultSchema, json('POST', createPlotLinkRequestSchema.parse({
      ...input, expected_version: expectedVersion
    })));
  },
  updateLink(workId, linkId, patch, expectedVersion) {
    return apiRequest(
      `${root(workId)}/links/${part(linkId)}`,
      linkResultSchema,
      json('PATCH', updatePlotLinkRequestSchema.parse({ ...patch, expected_version: expectedVersion }))
    );
  },
  causalCheckup(workId, branchId) {
    const query = branchId ? `?branch_id=${part(branchId)}` : '';
    return apiRequest(`${root(workId)}/causal-checkup${query}`, plotCausalCheckupResponseSchema);
  },
  deleteLink(workId, linkId) {
    return apiRequest(`${root(workId)}/links/${part(linkId)}`, versionResultSchema, { method: 'DELETE' });
  },
  createGroup(workId, input, expectedVersion) {
    return apiRequest(`${root(workId)}/groups`, groupResultSchema, json('POST', createPlotGroupRequestSchema.parse({
      ...input, expected_version: expectedVersion
    })));
  },
  updateGroup(workId, groupId, patch, expectedVersion) {
    return apiRequest(`${root(workId)}/groups/${part(groupId)}`, groupResultSchema, json('PATCH', updatePlotGroupRequestSchema.parse({
      ...patch, expected_version: expectedVersion
    })));
  },
  deleteGroup(workId, groupId) {
    return apiRequest(`${root(workId)}/groups/${part(groupId)}`, versionResultSchema, { method: 'DELETE' });
  },
  exportTree(workId) {
    return apiRequest(`${root(workId)}/export`, exportPlotTreeSchema);
  },
  importTree(workId, input) {
    return apiRequest(`${root(workId)}/import`, plotTreeResponseSchema, json('POST', importPlotTreeRequestSchema.parse(input)));
  },
  createBranch(workId, input) {
    return apiRequest(`${root(workId)}/branches`, branchListResultSchema, json('POST', createPlotBranchRequestSchema.parse(input)));
  },
  updateBranch(workId, branchId, patch) {
    return apiRequest(
      `${root(workId)}/branches/${part(branchId)}`,
      branchListResultSchema,
      json('PATCH', updatePlotBranchRequestSchema.parse(patch))
    );
  },
  deleteBranch(workId, branchId) {
    return apiRequest(`${root(workId)}/branches/${part(branchId)}`, branchListResultSchema, { method: 'DELETE' });
  },
  reorderBranches(workId, branches) {
    return apiRequest(
      `${root(workId)}/branches/order`,
      branchListResultSchema,
      json('PUT', reorderPlotBranchesRequestSchema.parse({ branches }))
    );
  },
  listVersions(workId, limit) {
    const search = limit === undefined ? '' : `?limit=${limit}`;
    return apiRequest(`${root(workId)}/versions${search}`, versionListResultSchema);
  },
  createVersion(workId, note) {
    return apiRequest(
      `${root(workId)}/versions`,
      versionCreateResultSchema,
      json('POST', createPlotVersionRequestSchema.parse({ note: note?.trim() || undefined }))
    );
  },
  diffVersion(workId, versionNo, against) {
    const value = against === undefined ? 'current' : String(against);
    return apiRequest(
      `${root(workId)}/versions/${versionNo}/diff?against=${part(value)}`,
      plotVersionDiffSchema
    );
  },
  rollbackVersion(workId, versionNo, expectedVersion) {
    return apiRequest(
      `${root(workId)}/versions/${versionNo}/rollback`,
      rollbackResultSchema,
      json('POST', rollbackPlotVersionRequestSchema.parse({ confirm: true, expected_version: expectedVersion }))
    );
  },
  suggestDerivationCharacters(workId, nodeId, limit) {
    const search = limit === undefined ? '' : `?limit=${limit}`;
    return apiRequest(
      `${root(workId)}/nodes/${part(nodeId)}/derivation-characters${search}`,
      rosterSuggestionListSchema
    );
  },
  listAnchors(workId, nodeId) {
    return apiRequest(`${root(workId)}/nodes/${part(nodeId)}/text-anchors`, anchorListResultSchema);
  },
  createAnchor(workId, nodeId, input) {
    return apiRequest(
      `${root(workId)}/nodes/${part(nodeId)}/text-anchors`,
      anchorCreateResultSchema,
      json('POST', createPlotTextAnchorRequestSchema.parse(input))
    );
  },
  validateAnchors(workId, nodeId) {
    return apiRequest(
      `${root(workId)}/nodes/${part(nodeId)}/text-anchors/validate`,
      anchorListResultSchema,
      { method: 'POST' }
    );
  },
  deleteAnchor(workId, nodeId, anchorId) {
    return apiRequest(
      `${root(workId)}/nodes/${part(nodeId)}/text-anchors/${part(anchorId)}`,
      anchorDeleteResultSchema,
      { method: 'DELETE' }
    );
  },
  listChapterRefs(workId, chapterId) {
    return apiRequest(
      `/api/v1/works/${part(workId)}/chapters/${part(chapterId)}/plot-node-refs`,
      chapterPlotNodeRefsSchema
    );
  },
  createNodeDraft(workId, nodeId, input) {
    return apiRequest(
      `${root(workId)}/nodes/${part(nodeId)}/draft`,
      z.object({ draft: plotNodeDraftSchema }),
      json('POST', createPlotNodeDraftRequestSchema.parse(input))
    );
  },
  workHealth(workId, refresh) {
    return apiRequest(`${root(workId)}/health${refresh ? '?refresh=true' : ''}`, plotWorkHealthResponseSchema);
  },
  updateNodeStatus(workId, nodeId, status, expectedVersion) {
    return apiRequest(
      `${root(workId)}/nodes/${part(nodeId)}/status`,
      updatePlotNodeStatusResponseSchema,
      json('PATCH', updatePlotNodeStatusRequestSchema.parse({ status, expected_version: expectedVersion }))
    );
  },
  createDerivation(workId, input) {
    return apiRequest(`${root(workId)}/derivations`, sessionResultSchema, json('POST', createDerivationSessionRequestSchema.parse(input)));
  },
  getDerivation(workId, sessionId) {
    return apiRequest(`${root(workId)}/derivations/${part(sessionId)}`, derivationDetailSchema);
  },
  updateDerivation(workId, sessionId, patch) {
    return apiRequest(`${root(workId)}/derivations/${part(sessionId)}`, sessionResultSchema, json('PATCH', updateDerivationSessionRequestSchema.parse(patch)));
  },
  generateStep(workId, sessionId) {
    return apiRequest(
      `${root(workId)}/derivations/${part(sessionId)}/steps`,
      stepTaskResultSchema,
      { method: 'POST' }
    );
  },
  updateStep(workId, sessionId, stepNo, patch) {
    return apiRequest(
      `${root(workId)}/derivations/${part(sessionId)}/steps/${stepNo}`,
      stepResultSchema,
      json('PATCH', updateDerivationStepRequestSchema.parse(patch))
    );
  },
  createCandidate(workId, sessionId, input) {
    return apiRequest(
      `${root(workId)}/derivations/${part(sessionId)}/candidates`,
      candidateResultSchema,
      json('POST', createDerivationCandidateRequestSchema.parse(input))
    );
  },
  confirmCandidate(workId, sessionId, candidateId, expectedVersion) {
    return apiRequest(
      `${root(workId)}/derivations/${part(sessionId)}/candidates/${part(candidateId)}/confirm`,
      confirmResultSchema,
      json('POST', confirmDerivationCandidateRequestSchema.parse({ expected_version: expectedVersion }))
    );
  },
  rejectCandidate(workId, sessionId, candidateId) {
    return apiRequest(
      `${root(workId)}/derivations/${part(sessionId)}/candidates/${part(candidateId)}/reject`,
      candidateResultSchema,
      { method: 'POST' }
    );
  },
  createForks(workId, sessionId, input) {
    return apiRequest(
      `${root(workId)}/derivations/${part(sessionId)}/forks`,
      forkListResultSchema,
      json('POST', createPlotForksRequestSchema.parse(input))
    );
  },
  compareForks(workId, sessionId) {
    return apiRequest(
      `${root(workId)}/derivations/${part(sessionId)}/forks/compare`,
      plotForkCompareResponseSchema
    );
  },
  adoptFork(workId, forkId, input) {
    return apiRequest(
      `${root(workId)}/forks/${part(forkId)}/adopt`,
      adoptPlotForkResponseSchema,
      json('POST', adoptPlotForkRequestSchema.parse(input))
    );
  },
  discardFork(workId, forkId) {
    return apiRequest(`${root(workId)}/forks/${part(forkId)}/discard`, forkResultSchema, { method: 'POST' });
  },
  createGeneration(workId, input) {
    return apiRequest(
      `${root(workId)}/generations`,
      generationDraftResultSchema,
      json('POST', createPlotGenerationRequestSchema.parse(input))
    );
  },
  getGeneration(workId, draftId) {
    return apiRequest(`${root(workId)}/generations/${part(draftId)}`, generationDraftResultSchema);
  },
  updateGeneration(workId, draftId, payload) {
    return apiRequest(
      `${root(workId)}/generations/${part(draftId)}`,
      generationDraftResultSchema,
      json('PATCH', updatePlotGenerationDraftRequestSchema.parse({ payload }))
    );
  },
  commitGeneration(workId, draftId, input) {
    return apiRequest(
      `${root(workId)}/generations/${part(draftId)}/commit`,
      generationCommitResultSchema,
      json('POST', commitPlotGenerationRequestSchema.parse(input))
    );
  },
  discardGeneration(workId, draftId) {
    return apiRequest(
      `${root(workId)}/generations/${part(draftId)}/discard`,
      generationDraftResultSchema,
      { method: 'POST' }
    );
  },
  listGenerations(workId, input) {
    const parsed = plotGenerationListQuerySchema.parse({
      status: input?.status?.length ? input.status.join(',') : undefined,
      page: input?.page,
      page_size: input?.page_size
    });
    const query = new URLSearchParams();
    if (parsed.status?.length) query.set('status', parsed.status.join(','));
    query.set('page', String(parsed.page ?? 1));
    query.set('page_size', String(parsed.page_size ?? PLOT_GENERATION_LIST_PAGE_SIZE));
    return apiRequest(`${root(workId)}/generations?${query.toString()}`, plotGenerationListResponseSchema);
  },
  createDiff(workId, input) {
    return apiRequest(
      `${root(workId)}/generate/diff`,
      generationDraftResultSchema,
      json('POST', createPlotGenerationDiffRequestSchema.parse(input))
    );
  },
  getDiff(workId, draftId) {
    return apiRequest(`${root(workId)}/generate/diff/${part(draftId)}`, plotGenerationDiffSchema);
  },
  mergeDiff(workId, draftId, input) {
    return apiRequest(
      `${root(workId)}/generate/diff/${part(draftId)}/merge`,
      mergePlotGenerationDiffResponseSchema,
      json('POST', mergePlotGenerationDiffRequestSchema.parse(input))
    );
  },
  previewTemplateDraft(workId, input) {
    return apiRequest(
      `${root(workId)}/template-drafts`,
      templateDraftResultSchema,
      json('POST', plotTemplatePreviewRequestSchema.parse(input))
    );
  },
  getTemplateDraft(workId, draftId) {
    return apiRequest(`${root(workId)}/template-drafts/${part(draftId)}`, templateDraftResultSchema);
  },
  commitTemplateDraft(workId, draftId) {
    return apiRequest(
      `${root(workId)}/template-drafts/${part(draftId)}/commit`,
      plotTemplateCommitResponseSchema,
      { method: 'POST' }
    );
  },
  discardTemplateDraft(workId, draftId) {
    return apiRequest(
      `${root(workId)}/template-drafts/${part(draftId)}/discard`,
      templateDraftResultSchema,
      { method: 'POST' }
    );
  }
};
