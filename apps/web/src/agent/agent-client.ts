import { z } from 'zod';
import {
  createAgentRequestSchema,
  createAgentResponseSchema,
  deleteAgentResponseSchema,
  aiToolListItemSchema,
  agentListItemSchema,
  listToolsResponseSchema,
  updateAgentRequestSchema,
  updateAgentResponseSchema,
  updateToolRequestSchema,
  updateToolResponseSchema,
  groupTreeNodeSchema,
  flowProgressSchema,
  agentVersionSummarySchema,
  type Agent,
  type AgentListItem,
  type AgentVersionSummary,
  type AiToolListItem,
  type CreateAgentRequest,
  type FlowProgress,
  type GroupTreeNode,
  type ModelConfig,
  type UpdateAgentRequest,
  type UpdateToolRequest
} from '@storyforge/contracts';
import { apiRequest } from '../api/client';

const root = '/api/v1';
const part = encodeURIComponent;
const json = (method: string, body: unknown): RequestInit => ({ method, body: JSON.stringify(body) });

// ───────────────────────────── Agent 管理 ─────────────────────────────

/**
 * 完整默认模型配置（M4-T6：契约 modelConfigSchema 缺省字段由 default 补齐）。
 * web 端表单仅编辑 temperature/max_tokens，提交时合并完整字段，避免触发契约层 422。
 */
export const DEFAULT_MODEL_CONFIG: ModelConfig = {
  temperature: 0.7,
  top_p: 1.0,
  max_tokens: 2048,
  system_prompt: '',
  stream: false,
  frequency_penalty: 0,
  presence_penalty: 0,
  response_format: 'text',
  stop: []
};

/**
 * 宽松 Agent schema（T3.1）：契约 agentStatusSchema 仅 active/disabled，但归档 Agent 后端返回
 * status='archived'。为让归档 Agent 在前端可展示（且不改契约层），此处把 archived 归一化为
 * disabled（输出仍为契约状态类型），并附加可选 is_archived 标志供页面区分「已归档」。
 */
const looseAgentSchema = agentListItemSchema.omit({ status: true }).extend({
  status: z.preprocess(
    (value) => (value === 'archived' ? 'disabled' : value),
    z.enum(['active', 'disabled'])
  ),
  is_archived: z.boolean().optional()
});

/** 宽松 Agent 列表项类型（is_archived 供页面区分归档态，可选以兼容既有构造） */
export type LooseAgentListItem = z.infer<typeof looseAgentSchema>;

/** 把服务端 Agent 原始对象解析为宽松列表项（archived 归一化 + is_archived 标记） */
function toLooseAgent(raw: Record<string, unknown>): LooseAgentListItem {
  const parsed = looseAgentSchema.parse(raw);
  return raw.status === 'archived' ? { ...parsed, is_archived: true } : parsed;
}

/** 列出当前作者全部 Agent（含绑定工具数；归档 Agent 归一化为 disabled + is_archived） */
export function listAgents() {
  return apiRequest(`${root}/ai-agents`, z.object({ agents: z.array(looseAgentSchema) }))
    .then((data) => ({ agents: data.agents.map((item) => toLooseAgent(item as unknown as Record<string, unknown>)) }));
}

/** 创建 Agent（默认互斥：is_default=true 时清掉其他默认） */
export function createAgent(input: CreateAgentRequest) {
  return apiRequest(`${root}/ai-agents`, createAgentResponseSchema, json('POST', createAgentRequestSchema.parse(input)));
}

/** 更新 Agent（名称 / 模型参数 / 状态 / 设默认） */
export function updateAgent(agentId: string, input: UpdateAgentRequest) {
  return apiRequest(`${root}/ai-agents/${part(agentId)}`, updateAgentResponseSchema, json('PATCH', updateAgentRequestSchema.parse(input)));
}

/** 软删 Agent（status='disabled' + 解绑工具） */
export function deleteAgent(agentId: string) {
  return apiRequest(`${root}/ai-agents/${part(agentId)}`, deleteAgentResponseSchema, { method: 'DELETE' });
}

/** 获取 Agent 详情（含已绑定工具列表；归档 Agent 归一化 + is_archived 标志） */
export function getAgentDetail(agentId: string) {
  return apiRequest(
    `${root}/ai-agents/${part(agentId)}`,
    z.object({ agent: looseAgentSchema, tools: z.array(aiToolListItemSchema) })
  ).then((data) => ({
    agent: toLooseAgent(data.agent as unknown as Record<string, unknown>),
    tools: data.tools
  }));
}

// ───────────────────────────── 工具管理 ─────────────────────────────

/** 列出全部创作工具（含绑定 Agent 概要） */
export function listTools() {
  return apiRequest(`${root}/ai-tools`, listToolsResponseSchema);
}

/** 更新工具（绑定 Agent / 启停 / 改名）；停用附「进行中任务不受影响」提示 */
export function updateTool(toolId: string, input: UpdateToolRequest) {
  return apiRequest(`${root}/ai-tools/${part(toolId)}`, updateToolResponseSchema, json('PATCH', updateToolRequestSchema.parse(input)));
}

export type { Agent, AgentListItem, AiToolListItem };

// ───────────────────────────── Agent 生命周期（F-08 / T3.1） ─────────────────────────────
// 端点返回 data 为裸 AgentEntity / 裸数组；契约层缺对应 response schema，此处用本地宽松 schema 承接。
// 注意：归档后 status='archived'，契约 agentStatusSchema 仅 active/disabled；前端解析时把 archived
// 归一化为 disabled（展示层区分「已归档」），避免契约解析失败（出口判据禁止改 contracts）。
const archivedSafeAgentSchema = z.object({
  id: z.string(),
  name: z.string(),
  status: z.union([z.literal('active'), z.literal('disabled'), z.literal('archived')]),
  platform: z.string(),
  model_id: z.string(),
  version_no: z.number(),
  archived_at: z.string().nullable().optional(),
  created_at: z.string(),
  updated_at: z.string()
});

/** 版本摘要列表响应（data.versions = AgentVersionSummary[]） */
const agentVersionsResponseSchema = z.object({
  versions: z.array(agentVersionSummarySchema)
});

/** 归档 Agent（status=archived） */
export function archiveAgent(agentId: string) {
  return apiRequest(`${root}/ai-agents/${part(agentId)}/archive`, archivedSafeAgentSchema, { method: 'POST', body: '{}' });
}

/** 恢复归档 Agent（status=active） */
export function restoreAgent(agentId: string) {
  return apiRequest(`${root}/ai-agents/${part(agentId)}/restore`, archivedSafeAgentSchema, { method: 'POST', body: '{}' });
}

/** 列出 Agent 版本摘要（不含快照内容） */
export function listAgentVersions(agentId: string) {
  return apiRequest(`${root}/ai-agents/${part(agentId)}/versions`, agentVersionsResponseSchema);
}

/** 回滚 Agent 到指定版本 */
export function rollbackAgent(agentId: string, versionNo: number) {
  return apiRequest(
    `${root}/ai-agents/${part(agentId)}/versions/${versionNo}/rollback`,
    archivedSafeAgentSchema,
    { method: 'POST', body: '{}' }
  );
}

// ───────────────────────────── Agent 分组（F-08 / T3.1） ─────────────────────────────

/** 获取作品级分组树（project_id = work.id） */
export function getAgentGroupTree(projectId: string) {
  return apiRequest(`${root}/ai-agent-groups/tree?project_id=${part(projectId)}`, z.array(groupTreeNodeSchema)) as Promise<GroupTreeNode[]>;
}

/** 覆盖/新建默认分组（key 为默认分组键，name/sort_order 覆盖） */
export function upsertGroupOverride(projectId: string, input: { key: string; name?: string; sort_order?: number; hidden?: boolean }) {
  return apiRequest(`${root}/ai-agent-groups/override`, z.object({ ok: z.boolean() }), json('POST', { project_id: projectId, ...input }));
}

/** 删除默认分组覆盖 */
export function deleteGroupOverride(projectId: string, key: string) {
  return apiRequest(`${root}/ai-agent-groups/override?project_id=${part(projectId)}&key=${part(key)}`, z.object({ ok: z.boolean() }), { method: 'DELETE' });
}

/** 创建手动分组 */
export function createManualGroup(projectId: string, input: { parent_key?: string | null; name: string; sort_order?: number }) {
  return apiRequest(`${root}/ai-agent-groups/manual`, z.object({ id: z.string(), name: z.string() }), json('POST', { project_id: projectId, ...input }));
}

/** 删除手动分组 */
export function deleteManualGroup(projectId: string, groupId: string) {
  return apiRequest(`${root}/ai-agent-groups/manual/${part(groupId)}?project_id=${part(projectId)}`, z.object({ ok: z.boolean() }), { method: 'DELETE' });
}

/** 把 Agent 设到手动分组（manual_group_key=null 表示移出分组） */
export function setAgentGroup(agentId: string, manualGroupKey: string | null) {
  return apiRequest(`${root}/ai-agents/${part(agentId)}/group`, archivedSafeAgentSchema, json('PUT', { manual_group_key: manualGroupKey }));
}

// ───────────────────────────── Agent provision / 进度 / 工具开关（F-09 / T3.2） ─────────────────────────────
// project_id = work.id（e2e 已验证约定）；roleId 为角色 id。

const provisionResponseSchema = z.object({
  flowAgents: z.array(z.unknown()),
  toolAgents: z.array(z.unknown())
});

/** 初始化作品级 Agent 流程（创建缺省 flow/tool Agent 并绑定角色） */
export function provisionProject(projectId: string) {
  return apiRequest(`${root}/ai-projects/${part(projectId)}/provision`, provisionResponseSchema, { method: 'POST', body: '{}' });
}

/** 把作品级角色绑定到 Agent 流程 */
export function bindRoles(projectId: string) {
  return apiRequest(`${root}/ai-projects/${part(projectId)}/bind-roles`, z.object({ created: z.number() }), { method: 'POST', body: '{}' });
}

/** 重置角色默认 Agent 流程（fill=补缺失 / replace=全量替换） */
export function resetRoleDefaultFlow(roleId: string, mode: 'fill' | 'replace') {
  return apiRequest(`${root}/ai-roles/${part(roleId)}/reset-default`, z.object({ created: z.number() }), json('POST', { mode }));
}

/** 读取角色流程进度 */
export function getRoleProgress(roleId: string) {
  return apiRequest(`${root}/ai-roles/${part(roleId)}/progress`, flowProgressSchema);
}

/** 重置角色流程进度 */
export function resetRoleProgress(roleId: string) {
  return apiRequest(`${root}/ai-roles/${part(roleId)}/progress/reset`, flowProgressSchema, { method: 'POST', body: '{}' });
}

/** 切换作品级工具的绑定 Agent（toolName 为工具名，如 knowledge_search） */
export function switchTool(projectId: string, toolName: string, agentId: string) {
  return apiRequest(
    `${root}/ai-projects/${part(projectId)}/tools/${part(toolName)}/switch`,
    z.object({ ok: z.boolean() }),
    json('POST', { agent_id: agentId })
  );
}

export type { AgentVersionSummary, FlowProgress };
