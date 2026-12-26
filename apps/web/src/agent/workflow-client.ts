import { z } from 'zod';
import {
  archiveWorkflowRequestSchema,
  aiTaskSchema,
  createWorkflowRequestSchema,
  deleteWorkflowResponseSchema,
  listWorkflowsResponseSchema,
  rollbackWorkflowRequestSchema,
  updateWorkflowRequestSchema,
  workflowResponseSchema,
  workflowVersionsResponseSchema,
  type CreateWorkflowInput,
  type AiTask,
  type UpdateWorkflowRequest,
  type Workflow,
  type WorkflowListItem,
  type WorkflowVersionSummary
} from '@storyforge/contracts';
import { apiRequest } from '../api/client';

const root = '/api/v1';
const part = encodeURIComponent;
const json = (method: string, body: unknown): RequestInit => ({ method, body: JSON.stringify(body) });

// ───────────────────────────── 工作流管理 ─────────────────────────────

/** 列出当前作者全部工作流（keyword / status 过滤 + 分页） */
export function listWorkflows(query?: { keyword?: string; status?: string; page?: number; page_size?: number }) {
  const params = new URLSearchParams();
  if (query?.keyword) params.set('keyword', query.keyword);
  if (query?.status) params.set('status', query.status);
  if (query?.page) params.set('page', String(query.page));
  if (query?.page_size) params.set('page_size', String(query.page_size));
  const qs = params.toString();
  return apiRequest(`${root}/ai-workflows${qs ? `?${qs}` : ''}`, listWorkflowsResponseSchema);
}

/** 创建工作流 */
export function createWorkflow(input: CreateWorkflowInput) {
  return apiRequest(`${root}/ai-workflows`, workflowResponseSchema, json('POST', createWorkflowRequestSchema.parse(input)));
}

/** 获取工作流详情（含版本快照） */
export function getWorkflow(workflowId: string) {
  return apiRequest(`${root}/ai-workflows/${part(workflowId)}`, workflowResponseSchema);
}

/** 更新工作流（名称/描述/平台配置/LLM 配置/启停；archived 需走归档接口） */
export function updateWorkflow(workflowId: string, input: UpdateWorkflowRequest) {
  return apiRequest(`${root}/ai-workflows/${part(workflowId)}`, workflowResponseSchema, json('PATCH', updateWorkflowRequestSchema.parse(input)));
}

/** 归档工作流（status=archived） */
export function archiveWorkflow(workflowId: string, input: { note?: string } = {}) {
  return apiRequest(`${root}/ai-workflows/${part(workflowId)}/archive`, workflowResponseSchema, json('POST', archiveWorkflowRequestSchema.parse(input)));
}

/** 恢复工作流（status=active） */
export function restoreWorkflow(workflowId: string) {
  return apiRequest(`${root}/ai-workflows/${part(workflowId)}/restore`, workflowResponseSchema, json('POST', {}));
}

/** 删除工作流（已归档硬删；未归档需 force=true） */
export function deleteWorkflow(workflowId: string, force = false) {
  return apiRequest(`${root}/ai-workflows/${part(workflowId)}${force ? '?force=true' : ''}`, deleteWorkflowResponseSchema, { method: 'DELETE' });
}

/** 列出工作流版本历史（摘要，降序，不含 snapshot 内容） */
export function listWorkflowVersions(workflowId: string) {
  return apiRequest(`${root}/ai-workflows/${part(workflowId)}/versions`, workflowVersionsResponseSchema);
}

/** 回滚工作流到指定版本 */
export function rollbackWorkflow(workflowId: string, versionNo: number, input: { note?: string } = {}) {
  return apiRequest(`${root}/ai-workflows/${part(workflowId)}/versions/${versionNo}/rollback`, workflowResponseSchema, json('POST', rollbackWorkflowRequestSchema.parse(input)));
}

// ───────────────────────────── 工作流运行（F-10 / T3.3） ─────────────────────────────
// POST /ai-workflows/:id/run 返回 202 + { aiTaskId }；
// GET  /ai-workflows/:id/runs/:aiTaskId 返回任务实体（复用契约 aiTaskSchema，不改契约层）。
const runWorkflowResponseSchema = z.object({ aiTaskId: z.string().uuid() });

/** 发起一次工作流运行（202 入队，返回任务 id） */
export function runWorkflow(workflowId: string) {
  return apiRequest(`${root}/ai-workflows/${part(workflowId)}/run`, runWorkflowResponseSchema, { method: 'POST', body: '{}' });
}

/** 查询某次运行的任务状态（queued / running / succeeded / failed / cancelled） */
export function getWorkflowRunStatus(workflowId: string, aiTaskId: string) {
  return apiRequest(
    `${root}/ai-workflows/${part(workflowId)}/runs/${part(aiTaskId)}`,
    aiTaskSchema
  );
}

export type { Workflow, WorkflowListItem, WorkflowVersionSummary, AiTask };
