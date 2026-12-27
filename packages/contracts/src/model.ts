import { z } from 'zod';

// ───────────────────────────── 模型管理契约 ─────────────────────────────
// 模型是「作者级 AI 模型选型目录」（静态注册表资源），供 Agent（model_id）与
// 工作流（llm_config.model）选型引用。与 workflow 不同，模型非版本化：
// 采用两态（active/disabled）+ 直接硬删，无归档/版本快照/回滚。

/** 模型状态：两态（静态资源，无 archived） */
export const modelStatusSchema = z.enum(['active', 'disabled']);

/** 模型厂商 */
export const modelProviderSchema = z.enum([
  'openai',
  'anthropic',
  'deepseek',
  'mock',
  'coze',
  'flowise',
  'other'
]);

/** 模型标识格式：字母/数字/点/下划线/连字符，1-80 位 */
export const modelIdSchema = z
  .string()
  .min(1, '模型标识不能为空')
  .max(80, '模型标识不能超过 80 字符')
  .regex(/^[A-Za-z0-9._-]+$/, '模型标识只能包含字母、数字、点、下划线、连字符');

/** 货币代码：3-8 位大写字母 */
export const currencySchema = z
  .string()
  .regex(/^[A-Z]{3,8}$/, '货币代码应为 3-8 位大写字母（如 USD）')
  .default('USD');

/** 价格（元/1K tokens）≥ 0 */
const priceSchema = z.number().nonnegative('价格不能为负数');

/**
 * 模型连接类型：普通 Provider 通道（provider）或 cURL OpenAI 兼容模板通道（curl_openai_chat）。
 * 定义在 model.ts（叶子模块）以避免 model-binding / curl-model 反向依赖造成循环。
 */
export const modelConnectionTypeSchema = z.enum(['provider', 'curl_openai_chat']);

/** cURL 模板鉴权方式（从请求头推断，脱敏摘要用；定义见 modelConnectionSummarySchema） */
export const curlAuthKindSchema = z.enum(['bearer', 'api_key', 'basic', 'none']);

/** 请求头数量上限（脱敏摘要 headers 上限，与 cURL 解析器同口径） */
export const CURL_HEADER_MAX_COUNT = 32;

/**
 * cURL 连接脱敏摘要（可安全回读/审计/日志；不含凭据、完整 URL 查询、请求体值）。
 * 定义在 model.ts（叶子模块）供 modelListItemSchema 扩展使用，避免循环依赖。
 */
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

/** 模型实体 */
export const modelSchema = z.object({
  id: z.string().uuid(),
  author_id: z.string().uuid(),
  name: z.string().min(1).max(80),
  provider: modelProviderSchema,
  model_id: modelIdSchema,
  context_window: z.number().int().nonnegative(),
  supports_tools: z.boolean(),
  supports_vision: z.boolean(),
  input_price: z.number().nonnegative(),
  output_price: z.number().nonnegative(),
  currency: z.string().regex(/^[A-Z]{3,8}$/),
  status: modelStatusSchema,
  sort_order: z.number().int(),
  created_at: z.string(),
  updated_at: z.string()
});

/**
 * 列表项：实体字段 + 可选连接元数据。
 * - 普通 Provider 条目：connection_type = 'provider'，无 connection_summary；
 * - cURL 条目：connection_type = 'curl_openai_chat'，connection_summary 为脱敏摘要。
 * connection_type / connection_summary 只存在于列表/详情响应（由连接表批量补充），不在目录实体。
 */
export const modelListItemSchema = modelSchema.extend({
  connection_type: modelConnectionTypeSchema.optional(),
  connection_summary: modelConnectionSummarySchema.optional()
});

/** 创建模型请求（默认字段可选，parse 后必填） */
export const createModelRequestSchema = z.object({
  name: z.string().min(1, '名称不能为空').max(80, '名称不能超过 80 字符'),
  provider: modelProviderSchema.default('other'),
  model_id: modelIdSchema,
  context_window: z.number().int().nonnegative().default(0),
  supports_tools: z.boolean().default(false),
  supports_vision: z.boolean().default(false),
  input_price: priceSchema.default(0),
  output_price: priceSchema.default(0),
  currency: currencySchema,
  status: modelStatusSchema.default('active'),
  sort_order: z.number().int().default(0)
});

/** 更新模型请求：至少一项，且 status 仅 active/disabled */
export const updateModelRequestSchema = z
  .object({
    name: z.string().min(1).max(80).optional(),
    provider: modelProviderSchema.optional(),
    model_id: modelIdSchema.optional(),
    context_window: z.number().int().nonnegative().optional(),
    supports_tools: z.boolean().optional(),
    supports_vision: z.boolean().optional(),
    input_price: priceSchema.optional(),
    output_price: priceSchema.optional(),
    currency: z.string().regex(/^[A-Z]{3,8}$/).optional(),
    status: modelStatusSchema.optional(),
    sort_order: z.number().int().optional()
  })
  .refine((data) => Object.keys(data).length > 0, { message: '至少提供一个要更新的字段' });

/** 列表查询参数（P0 校验：keyword 长度、status 枚举、page 正整数、page_size 上限 100） */
export const listModelsQuerySchema = z.object({
  keyword: z.string().max(80).optional(),
  status: modelStatusSchema.optional(),
  page: z.coerce.number().int().positive().optional(),
  page_size: z.coerce.number().int().positive().max(100).optional()
});

/** 列表响应：与后端 listModels 返回形状一致（裸列表 + 分页元数据） */
export const listModelsResponseSchema = z.object({
  models: z.array(modelListItemSchema),
  total: z.number().int().nonnegative(),
  page: z.number().int().positive(),
  page_size: z.number().int().positive()
});

/** 单项响应：后端以裸 Model 返回（ok() 包裹为 { data }），前端直接解析 data 为 Model */
export const modelResponseSchema = modelSchema;

/** 删除响应 */
export const deleteModelResponseSchema = z.object({
  deleted: z.boolean(),
  id: z.string().uuid()
});

// ───────────────────────────── 模型错误码 ─────────────────────────────

/**
 * 模型模块结构化错误码（P0：错误码结构化）。
 * 与 api 侧 ModelService 抛出的 HttpException({ code }) 逐字一致，
 * 前端可据此映射可读文案。
 */
export const modelErrorCodes = [
  'MODEL_NOT_FOUND',
  'MODEL_DISABLED',
  'MODEL_BINDING_CONFLICT',
  'MODEL_NOT_CONFIGURED',
  'MODEL_NOT_SUPPORTED_BY_CHANNEL',
  'MODEL_DUPLICATE_ID'
] as const;

export type ModelErrorCode = (typeof modelErrorCodes)[number];

// ───────────────────────────── 类型导出 ─────────────────────────────

export type ModelStatus = z.infer<typeof modelStatusSchema>;
export type ModelProvider = z.infer<typeof modelProviderSchema>;
export type Model = z.infer<typeof modelSchema>;
export type ModelListItem = z.infer<typeof modelListItemSchema>;
export type CreateModelInput = z.input<typeof createModelRequestSchema>;
export type CreateModelRequest = z.infer<typeof createModelRequestSchema>;
export type UpdateModelInput = z.input<typeof updateModelRequestSchema>;
export type UpdateModelRequest = z.infer<typeof updateModelRequestSchema>;
export type ListModelsQuery = z.infer<typeof listModelsQuerySchema>;
export type ListModelsResponse = z.infer<typeof listModelsResponseSchema>;
export type ModelResponse = z.infer<typeof modelResponseSchema>;
export type DeleteModelResponse = z.infer<typeof deleteModelResponseSchema>;
export type ModelConnectionType = z.infer<typeof modelConnectionTypeSchema>;
export type CurlAuthKind = z.infer<typeof curlAuthKindSchema>;
export type ModelConnectionSummary = z.infer<typeof modelConnectionSummarySchema>;
