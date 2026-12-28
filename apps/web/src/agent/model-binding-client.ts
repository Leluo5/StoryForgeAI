import {
  deleteModelBindingResponseSchema,
  effectiveModelResponseSchema,
  modelBindingListResponseSchema,
  modelBindingSchema,
  modelLegacyReportResponseSchema,
  upsertModelBindingRequestSchema,
  type DeleteModelBindingResponse,
  type EffectiveModelResponse,
  type ModelBinding,
  type ModelBindingListResponse,
  type ModelFunctionKey,
  type ModelBindingScope,
  type ModelLegacyReportResponse,
  type UpsertModelBindingInput
} from '@storyforge/contracts';
import { apiRequest } from '../api/client';

const root = '/api/v1';
const part = encodeURIComponent;
const json = (method: string, body: unknown): RequestInit => ({ method, body: JSON.stringify(body) });

// ───────────────────────────── 模型绑定客户端（模型配置中心 P2） ─────────────────────────────
// 覆盖全局 / 作品 / 功能（实例或内置功能键）/ 知识库库务 四类绑定的读写，
// 以及「按上下文预览生效模型 + 继承来源 + 回退原因」。全部经契约 schema 解析。

export interface ModelBindingListQuery {
  scope?: ModelBindingScope;
  work_id?: string;
  function_key?: ModelFunctionKey;
  target_id?: string;
  page?: number;
  page_size?: number;
}

/** 列出绑定（按 scope / work_id / function_key / target_id 过滤 + 分页） */
export function listBindings(query: ModelBindingListQuery = {}) {
  const params = new URLSearchParams();
  if (query.scope) params.set('scope', query.scope);
  if (query.work_id) params.set('work_id', query.work_id);
  if (query.function_key) params.set('function_key', query.function_key);
  if (query.target_id) params.set('target_id', query.target_id);
  if (query.page) params.set('page', String(query.page));
  if (query.page_size) params.set('page_size', String(query.page_size));
  const qs = params.toString();
  return apiRequest<ModelBindingListResponse>(
    `${root}/ai-model-bindings${qs ? `?${qs}` : ''}`,
    modelBindingListResponseSchema
  );
}

/** 创建或更新绑定（按 scope 分支校验；model_catalog_id 必须是当前作者启用模型） */
export function upsertBinding(input: UpsertModelBindingInput) {
  return apiRequest<ModelBinding>(
    `${root}/ai-model-bindings`,
    modelBindingSchema,
    json('PUT', upsertModelBindingRequestSchema.parse(input))
  );
}

/** 解除绑定 */
export function deleteBinding(bindingId: string) {
  return apiRequest<DeleteModelBindingResponse>(
    `${root}/ai-model-bindings/${part(bindingId)}`,
    deleteModelBindingResponseSchema,
    { method: 'DELETE' }
  );
}

/** 按上下文预览生效模型、来源与回退原因（§2.2） */
export interface EffectiveModelQuery {
  /** Agent 实例（可带 work_id 补充上下文） */
  agent_id?: string;
  /** 工作流实例（可带 work_id 补充上下文） */
  workflow_id?: string;
  /** 作品内内置功能键（带 work_id） */
  function_key?: ModelFunctionKey;
  /** 作品上下文 */
  work_id?: string;
  /** 知识库库务独立解析（不读作品级/功能级） */
  knowledge_agent?: boolean;
}

export function getEffective(query: EffectiveModelQuery = {}) {
  const params = new URLSearchParams();
  if (query.agent_id) params.set('agent_id', query.agent_id);
  if (query.workflow_id) params.set('workflow_id', query.workflow_id);
  if (query.function_key) params.set('function_key', query.function_key);
  if (query.work_id) params.set('work_id', query.work_id);
  if (query.knowledge_agent) params.set('knowledge_agent', 'true');
  const qs = params.toString();
  return apiRequest<EffectiveModelResponse>(
    `${root}/ai-model-bindings/effective${qs ? `?${qs}` : ''}`,
    effectiveModelResponseSchema
  );
}

/** 旧配置迁移报告：按作者列出旧模型值、目录匹配情况与未匹配原因（P4，只读） */
export function getLegacyReport() {
  return apiRequest<ModelLegacyReportResponse>(
    `${root}/ai-model-bindings/legacy-report`,
    modelLegacyReportResponseSchema
  );
}

export type { EffectiveModelResponse, ModelBinding, ModelLegacyReportResponse };
