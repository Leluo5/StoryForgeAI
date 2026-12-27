import {
  curlModelImportResponseSchema,
  curlModelPreviewResponseSchema,
  curlModelReplaceResponseSchema,
  type CurlModelImportInput,
  type CurlModelPreviewResponse,
  type CurlModelReplaceResponse
} from '@storyforge/contracts';
import { apiRequest } from '../api/client';

const root = '/api/v1';
const part = encodeURIComponent;
const json = (method: string, body: unknown): RequestInit => ({ method, body: JSON.stringify(body) });

// ───────────────────────────── cURL 模型连接（P2b） ─────────────────────────────

/**
 * 预览 cURL：解析文本并返回脱敏摘要与拟创建字段。
 * 不落库、不发请求；预览只展示脱敏摘要（host/path/请求头名称/请求体字段/model/是否有凭据），
 * 绝不展示请求头与请求体敏感值。
 */
export function previewCurl(curl: string): Promise<CurlModelPreviewResponse> {
  return apiRequest(`${root}/ai-models/curl/preview`, curlModelPreviewResponseSchema, json('POST', { curl }));
}

/** 导入 cURL：解析并创建模型目录条目与连接；不创建任何层级绑定。 */
export function importCurl(input: CurlModelImportInput) {
  return apiRequest(`${root}/ai-models/curl`, curlModelImportResponseSchema, json('POST', input));
}

/** 替换 cURL 连接模板与凭据：重新粘贴 cURL，替换已有条目的模板；保留条目元数据。 */
export function replaceCurl(modelId: string, curl: string): Promise<CurlModelReplaceResponse> {
  return apiRequest(`${root}/ai-models/${part(modelId)}/curl`, curlModelReplaceResponseSchema, json('PUT', { curl }));
}

export type { CurlModelPreviewResponse, CurlModelReplaceResponse };
