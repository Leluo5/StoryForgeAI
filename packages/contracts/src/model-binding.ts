import { z } from 'zod';
import { modelProviderSchema, modelErrorCodes, modelConnectionTypeSchema } from './model';

// 模型连接类型 schema 定义在 model.ts（叶子模块，避免循环依赖），此处仅 re-export 保持对外符号名不变。
export { modelConnectionTypeSchema };

// ───────────────────────────── 模型绑定契约（模型配置中心 P1） ─────────────────────────────
// ai_model_bindings：作者级配置层级（全局 / 作品 / 功能 / 知识库库务）。
// 绑定只引用模型目录条目 ID；model_catalog_id 为空表示引用失效（解析按未设置处理）。

/** 绑定作用域：全局 / 作品 / 功能（实例或内置功能键）/ 知识库库务 Agent */
export const modelBindingScopeSchema = z.enum(['global', 'work', 'function', 'knowledge_agent']);

export const modelBindingScopeValues = modelBindingScopeSchema.options;

/**
 * 功能键：`agent` / `workflow` 为实例级（配 target_id）；
 * 其余为作品内内置功能键（配 work_id，无 target_id）。
 */
export const modelFunctionKeySchema = z.enum([
  'agent',
  'workflow',
  'chapter',
  'plot',
  'character',
  'character_map',
  'editor',
  'role_profile',
  'chat_room'
]);

export const modelFunctionKeyValues = modelFunctionKeySchema.options;

/** 实例级功能键（Agent / 工作流实例绑定） */
export const modelInstanceFunctionKeys = ['agent', 'workflow'] as const;

/** 作品内内置功能键 */
export const modelBuiltInFunctionKeys = [
  'chapter',
  'plot',
  'character',
  'character_map',
  'editor',
  'role_profile',
  'chat_room'
] as const;

/** 生效模型的来源层级 */
export const modelResolutionSourceScopeSchema = z.enum([
  'function',
  'work',
  'global',
  'knowledge_agent',
  'legacy'
]);

/** 生效模型的连接类型（P1 仅 provider；cURL 在 P1b/P3b 落地） */
// modelConnectionTypeSchema 定义已下沉到 model.ts（避免循环依赖），此处不再重复定义。

/** 回退原因（解析时记录被跳过的层级） */
export const modelFallbackReasonSchema = z.object({
  /** 被跳过的层级：function / work / global / knowledge_agent / legacy */
  scope: z.string().min(1).max(32),
  /** 原因：model_disabled / model_deleted / binding_missing / legacy_unmatched 等 */
  reason: z.string().min(1).max(40)
});

/** 模型绑定实体（后端绑定记录） */
export const modelBindingSchema = z.object({
  id: z.string().uuid(),
  author_id: z.string().uuid(),
  scope: modelBindingScopeSchema,
  work_id: z.string().uuid().nullable(),
  function_key: z.string().max(80).nullable(),
  target_id: z.string().uuid().nullable(),
  model_catalog_id: z.string().uuid().nullable(),
  created_at: z.string(),
  updated_at: z.string()
});

/**
 * 创建或更新绑定请求（按 scope 分支）。
 * - global / knowledge_agent：只带 scope + model_catalog_id；
 * - work：带 work_id；
 * - function + function_key ∈ {agent, workflow}：实例绑定，带 target_id，禁止 work_id；
 * - function + 内置功能键：作品内绑定，带 work_id，禁止 target_id。
 */
const functionBindingRequestSchema = z
  .object({
    scope: z.literal('function'),
    function_key: modelFunctionKeySchema,
    target_id: z.string().uuid().optional(),
    work_id: z.string().uuid().optional(),
    model_catalog_id: z.string().uuid()
  })
  .superRefine((data, ctx) => {
    const isInstance = (modelInstanceFunctionKeys as readonly string[]).includes(data.function_key);
    if (isInstance) {
      if (!data.target_id) {
        ctx.addIssue({ code: 'custom', message: 'Agent/工作流实例绑定必须提供 target_id' });
      }
      if (data.work_id) {
        ctx.addIssue({ code: 'custom', message: '实例绑定不得携带 work_id' });
      }
    } else {
      if (!data.work_id) {
        ctx.addIssue({ code: 'custom', message: '内置功能绑定必须提供 work_id' });
      }
      if (data.target_id) {
        ctx.addIssue({ code: 'custom', message: '内置功能绑定不得提供 target_id' });
      }
    }
  });

/**
 * 创建或更新绑定请求（按 scope 分支校验，见各分支说明）。
 * discriminatedUnion 不接受 superRefine 的 ZodEffects，故用单 object + superRefine。
 */
export const upsertModelBindingRequestSchema = z
  .object({
    scope: modelBindingScopeSchema,
    work_id: z.string().uuid().optional(),
    function_key: modelFunctionKeySchema.optional(),
    target_id: z.string().uuid().optional(),
    model_catalog_id: z.string().uuid()
  })
  .superRefine((data, ctx) => {
    const { scope } = data;
    if (scope === 'global' || scope === 'knowledge_agent') {
      if (data.work_id || data.function_key || data.target_id) {
        ctx.addIssue({ code: 'custom', message: `${scope} 绑定不得携带 work_id/function_key/target_id` });
      }
      return;
    }
    if (scope === 'work') {
      if (!data.work_id) ctx.addIssue({ code: 'custom', message: '作品级绑定必须提供 work_id' });
      if (data.function_key || data.target_id) {
        ctx.addIssue({ code: 'custom', message: '作品级绑定不得携带 function_key/target_id' });
      }
      return;
    }
    // scope === 'function'
    if (!data.function_key) {
      ctx.addIssue({ code: 'custom', message: '功能级绑定必须提供 function_key' });
      return;
    }
    const isInstance = (modelInstanceFunctionKeys as readonly string[]).includes(data.function_key);
    if (isInstance) {
      if (!data.target_id) {
        ctx.addIssue({ code: 'custom', message: 'Agent/工作流实例绑定必须提供 target_id' });
      }
      if (data.work_id) {
        ctx.addIssue({ code: 'custom', message: '实例绑定不得携带 work_id' });
      }
    } else {
      if (!data.work_id) {
        ctx.addIssue({ code: 'custom', message: '内置功能绑定必须提供 work_id' });
      }
      if (data.target_id) {
        ctx.addIssue({ code: 'custom', message: '内置功能绑定不得提供 target_id' });
      }
    }
  });

/** 绑定列表查询：scope / work_id / function_key / target_id 过滤 + 分页 */
export const listModelBindingsQuerySchema = z.object({
  scope: modelBindingScopeSchema.optional(),
  work_id: z.string().uuid().optional(),
  function_key: modelFunctionKeySchema.optional(),
  target_id: z.string().uuid().optional(),
  page: z.coerce.number().int().positive().optional(),
  page_size: z.coerce.number().int().positive().max(100).optional()
});

/** 绑定列表响应（裸列表 + 分页元数据，与后端 listBindings 一致） */
export const modelBindingListResponseSchema = z.object({
  bindings: z.array(modelBindingSchema),
  total: z.number().int().nonnegative(),
  page: z.number().int().positive(),
  page_size: z.number().int().positive()
});

/** 生效模型解析结果（effective 接口响应，§2.2） */
export const effectiveModelResponseSchema = z.object({
  /** 引用的模型目录条目；旧配置兜底时无目录条目，为 null */
  model_catalog_id: z.string().uuid().nullable().default(null),
  provider: modelProviderSchema,
  model_id: z.string(),
  connection_type: modelConnectionTypeSchema,
  source_scope: modelResolutionSourceScopeSchema,
  source_ref: z.string().nullable().default(null),
  fallback_reasons: z.array(modelFallbackReasonSchema).default([])
});

/** 绑定删除响应 */
export const deleteModelBindingResponseSchema = z.object({
  deleted: z.boolean(),
  id: z.string().uuid()
});

// ───────────────────────────── 错误码 ─────────────────────────────

/**
 * 模型绑定与解析错误码（复用模型模块统一错误码表，避免双份漂移）。
 * P1 使用：MODEL_BINDING_CONFLICT / MODEL_NOT_CONFIGURED / MODEL_NOT_FOUND / MODEL_DISABLED。
 */
export const modelBindingErrorCodes = modelErrorCodes;

export type ModelBindingErrorCode = (typeof modelBindingErrorCodes)[number];

// ───────────────────────────── 类型导出 ─────────────────────────────

export type ModelBindingScope = z.infer<typeof modelBindingScopeSchema>;
export type ModelFunctionKey = z.infer<typeof modelFunctionKeySchema>;
export type ModelResolutionSourceScope = z.infer<typeof modelResolutionSourceScopeSchema>;
export type { ModelConnectionType } from './model';
export type ModelFallbackReason = z.infer<typeof modelFallbackReasonSchema>;
export type ModelBinding = z.infer<typeof modelBindingSchema>;
export type UpsertModelBindingInput = z.input<typeof upsertModelBindingRequestSchema>;
export type UpsertModelBindingRequest = z.infer<typeof upsertModelBindingRequestSchema>;
export type ListModelBindingsQuery = z.infer<typeof listModelBindingsQuerySchema>;
export type ModelBindingListResponse = z.infer<typeof modelBindingListResponseSchema>;
export type EffectiveModelResponse = z.infer<typeof effectiveModelResponseSchema>;
export type DeleteModelBindingResponse = z.infer<typeof deleteModelBindingResponseSchema>;
