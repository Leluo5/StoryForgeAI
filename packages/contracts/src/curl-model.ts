import { z } from 'zod';
import { modelProviderSchema, modelErrorCodes } from './model';
import { modelConnectionTypeSchema } from './model-binding';

// ───────────────────────────── cURL 模型连接契约（模型配置中心 P1b） ─────────────────────────────
// 第一期只支持 OpenAI 兼容 Chat Completions 的 cURL：
//   - 解析 cURL 文本 → 规范化模板 + 脱敏摘要（不落库、不访问 URL、不执行 shell）；
//   - 模板（URL/请求头/请求体/凭据）整体 AES-256-GCM 密文入库，接口不回读；
//   - 导入只生成模型目录条目，不创建任何层级绑定；重复 model_id 冲突显式处理。

/** cURL 文本长度上限（16 KiB） */
export const CURL_TEXT_MAX_BYTES = 16 * 1024;
/** 解析后请求头数量上限 */
export const CURL_HEADER_MAX_COUNT = 32;
/** 请求 JSON 体大小上限（64 KiB） */
export const CURL_BODY_MAX_BYTES = 64 * 1024;

/** 模板类型：第一期只允许 curl_openai_chat，为 curl_generic 预留 */
export const curlTemplateTypeSchema = z.enum(['curl_openai_chat']);

/** 鉴权方式（从请求头推断，脱敏摘要用） */
export const curlAuthKindSchema = z.enum(['bearer', 'api_key', 'basic', 'none']);

/** 脱敏摘要（可安全回读/审计/日志；不含凭据、完整 URL 查询、请求体值） */
export const modelConnectionSummarySchema = z.object({
  /** 请求方法（首期校验 POST） */
  method: z.string().min(1).max(10),
  /** 主机名（不含协议与路径） */
  host: z.string().min(1).max(255),
  /** 请求路径（不含查询串） */
  path: z.string().min(1).max(512),
  /** 请求头名称列表（不含值） */
  headers: z.array(z.string().min(1).max(80)).max(CURL_HEADER_MAX_COUNT),
  /** 请求体字段名列表（不含值） */
  body_fields: z.array(z.string().min(1).max(80)).max(64),
  /** 模板中的 model 值 */
  model: z.string().min(1).max(80),
  /** 鉴权方式 */
  auth: curlAuthKindSchema,
  /** 是否包含凭据（Authorization / api-key 等） */
  has_credential: z.boolean()
});

/** 解析后的规范化模板（仅服务端内部使用；不对外暴露） */
export const curlTemplateSchema = z.object({
  type: curlTemplateTypeSchema,
  protocol_version: z.literal(1),
  method: z.literal('POST'),
  url: z.string().min(1).max(2048),
  /** 请求头：名称→值（含鉴权头，运行时调用方不可覆盖） */
  headers: z.record(z.string().min(1).max(80), z.string().max(2048)),
  /** 默认 JSON 请求体（含 model/messages 占位；运行时以当前调用覆盖对应字段） */
  body: z.record(z.string(), z.unknown()),
  /** 鉴权方式（派生，运行时校验用） */
  auth: curlAuthKindSchema
});

/** cURL 导入请求：原始 cURL 文本 + 模型目录元数据 */
export const curlModelImportRequestSchema = z.object({
  curl: z.string().min(1, 'cURL 文本不能为空').max(CURL_TEXT_MAX_BYTES, `cURL 文本不能超过 ${CURL_TEXT_MAX_BYTES} 字节`),
  name: z.string().min(1, '名称不能为空').max(80, '名称不能超过 80 字符'),
  model_id: z.string().min(1).max(80).regex(/^[A-Za-z0-9._-]+$/, '模型标识只能包含字母、数字、点、下划线、连字符'),
  provider: modelProviderSchema.default('other'),
  context_window: z.number().int().nonnegative().default(0),
  supports_tools: z.boolean().default(false),
  supports_vision: z.boolean().default(false),
  input_price: z.number().nonnegative().default(0),
  output_price: z.number().nonnegative().default(0),
  currency: z.string().regex(/^[A-Z]{3,8}$/).default('USD'),
  sort_order: z.number().int().default(0)
});

/** cURL 预览请求：只粘贴 cURL 文本（不创建条目） */
export const curlModelPreviewRequestSchema = z.object({
  curl: z.string().min(1, 'cURL 文本不能为空').max(CURL_TEXT_MAX_BYTES, `cURL 文本不能超过 ${CURL_TEXT_MAX_BYTES} 字节`)
});

/** cURL 预览响应：脱敏摘要 + 拟创建字段（不回显模板/凭据） */
export const curlModelPreviewResponseSchema = z.object({
  summary: modelConnectionSummarySchema,
  /** 拟创建模型字段（来自解析的 model 值，供前端预填） */
  suggested: z.object({
    model_id: z.string().min(1).max(80),
    provider: modelProviderSchema
  })
});

/** cURL 连接替换请求：重新粘贴 cURL 文本，替换已有条目的模板与凭据 */
export const curlModelReplaceRequestSchema = z.object({
  curl: z.string().min(1, 'cURL 文本不能为空').max(CURL_TEXT_MAX_BYTES, `cURL 文本不能超过 ${CURL_TEXT_MAX_BYTES} 字节`)
});

/** 导入响应：创建的模型目录条目 + 连接摘要（不回显模板） */
export const curlModelImportResponseSchema = z.object({
  model_id: z.string().uuid(),
  connection_type: modelConnectionTypeSchema,
  summary: modelConnectionSummarySchema
});

/** 替换响应 */
export const curlModelReplaceResponseSchema = z.object({
  model_id: z.string().uuid(),
  summary: modelConnectionSummarySchema
});

// ───────────────────────────── 错误码 ─────────────────────────────

/**
 * cURL 模型连接错误码（复用模型模块统一错误码表，P1b 新增 cURL 相关）。
 */
export const curlModelErrorCodes = [
  ...modelErrorCodes,
  'CURL_PARSE_FAILED',
  'CURL_PROTOCOL_UNSUPPORTED',
  'CURL_ENDPOINT_BLOCKED',
  'MODEL_ENCRYPTION_NOT_CONFIGURED',
  'MODEL_CONNECTION_NOT_FOUND'
] as const;

export type CurlModelErrorCode = (typeof curlModelErrorCodes)[number];

// ───────────────────────────── 类型导出 ─────────────────────────────

export type CurlTemplateType = z.infer<typeof curlTemplateTypeSchema>;
export type CurlAuthKind = z.infer<typeof curlAuthKindSchema>;
export type ModelConnectionSummary = z.infer<typeof modelConnectionSummarySchema>;
export type CurlTemplate = z.infer<typeof curlTemplateSchema>;
export type CurlModelImportInput = z.input<typeof curlModelImportRequestSchema>;
export type CurlModelImportRequest = z.infer<typeof curlModelImportRequestSchema>;
export type CurlModelPreviewRequest = z.infer<typeof curlModelPreviewRequestSchema>;
export type CurlModelPreviewResponse = z.infer<typeof curlModelPreviewResponseSchema>;
export type CurlModelReplaceRequest = z.infer<typeof curlModelReplaceRequestSchema>;
export type CurlModelImportResponse = z.infer<typeof curlModelImportResponseSchema>;
export type CurlModelReplaceResponse = z.infer<typeof curlModelReplaceResponseSchema>;
