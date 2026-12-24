import { z } from 'zod';

// F4 作者级站点设置契约（站点信息 / LLM 配置 / 平台凭据）。
// 用户明确选择「完整入库含 api_key/pat」——打破新架构「敏感凭据禁止入库」约束，对齐旧架构完整功能，风险由用户权衡接受。
// 作用域为作者级：每个作者一条 site_config，作者登录即可访问自己的后台，无独立认证。

// ───────────────────────────── LLM 配置（完整含 api_key） ─────────────────────────────

export const llmConfigSchema = z
  .object({
    base_url: z.string().trim().min(1).max(500).optional(),
    api_key: z.string().trim().min(1).max(500).optional(),
    model: z.string().trim().min(1).max(200).optional()
  })
  .default({});
export type LlmConfig = z.infer<typeof llmConfigSchema>;

// ───────────────────────────── 平台凭据（作者级，消费方优先读取） ─────────────────────────────

export const cozeCredentialsSchema = z
  .object({
    base_url: z.string().trim().min(1).max(500).optional(),
    pat: z.string().trim().min(1).max(1000).optional()
  })
  .default({});
export const flowiseCredentialsSchema = z
  .object({
    base_url: z.string().trim().min(1).max(500).optional(),
    api_key: z.string().trim().min(1).max(1000).optional()
  })
  .default({});
export const fastgptCredentialsSchema = z
  .object({
    base_url: z.string().trim().min(1).max(500).optional(),
    api_key: z.string().trim().min(1).max(1000).optional(),
    dataset_id: z.string().trim().min(1).max(200).optional()
  })
  .default({});
export const n8nCredentialsSchema = z
  .object({
    webhook_url: z.string().trim().min(1).max(500).optional(),
    token: z.string().trim().min(1).max(1000).optional()
  })
  .default({});

export const platformCredentialsSchema = z
  .object({
    coze: cozeCredentialsSchema.optional(),
    flowise: flowiseCredentialsSchema.optional(),
    fastgpt: fastgptCredentialsSchema.optional(),
    n8n: n8nCredentialsSchema.optional()
  })
  .default({});
export type PlatformCredentials = z.infer<typeof platformCredentialsSchema>;

// ───────────────────────────── 读取响应（脱敏：非密钥字段 + 已配置布尔位，F-03 / T1.1） ─────────────────────────────

// 06 域 T1.1（D-2=B）：GET /site-config 与 PUT 响应都不再回传 api_key / pat / token 原值，
// 只回传「非密钥字段 + *_configured 布尔位」。密钥字段在契约里保持 optional，
// 因此旧客户端按旧形状解析新响应不会崩（缺失即视为未回传），旧服务端响应也能被新 schema 解析。

export const llmConfigReadSchema = z
  .object({
    base_url: z.string().optional(),
    model: z.string().optional(),
    /** 是否已配置 API 密钥（不回传原值） */
    api_key_configured: z.boolean().default(false)
  })
  // 缺省（无 llm_config）按「未配置」处理，旧客户端 / 空配置都能解析
  .default({ api_key_configured: false });
export type LlmConfigRead = z.infer<typeof llmConfigReadSchema>;

export const cozeCredentialsReadSchema = z.object({
  base_url: z.string().optional(),
  /** 是否已配置 PAT（不回传原值） */
  pat_configured: z.boolean().default(false)
});

export const flowiseCredentialsReadSchema = z.object({
  base_url: z.string().optional(),
  /** 是否已配置 API 密钥（不回传原值） */
  api_key_configured: z.boolean().default(false)
});

export const fastgptCredentialsReadSchema = z.object({
  base_url: z.string().optional(),
  dataset_id: z.string().optional(),
  /** 是否已配置 API 密钥（不回传原值） */
  api_key_configured: z.boolean().default(false)
});

export const n8nCredentialsReadSchema = z.object({
  webhook_url: z.string().optional(),
  /** 是否已配置 Token（不回传原值） */
  token_configured: z.boolean().default(false)
});

export const platformCredentialsReadSchema = z
  .object({
    coze: cozeCredentialsReadSchema.optional(),
    flowise: flowiseCredentialsReadSchema.optional(),
    fastgpt: fastgptCredentialsReadSchema.optional(),
    n8n: n8nCredentialsReadSchema.optional()
  })
  .default({});
export type PlatformCredentialsRead = z.infer<typeof platformCredentialsReadSchema>;

export const siteConfigResponseSchema = z.object({
  site_name: z.string().trim().min(1).max(120),
  site_description: z.string().max(2000),
  theme: z.enum(['light', 'dark']),
  llm_config: llmConfigReadSchema,
  platform_credentials: platformCredentialsReadSchema
});
export type SiteConfigResponse = z.infer<typeof siteConfigResponseSchema>;

export const getSiteConfigResponseSchema = z.object({
  config: siteConfigResponseSchema
});
export type GetSiteConfigResponse = z.infer<typeof getSiteConfigResponseSchema>;

// ───────────────────────────── 站点设置更新请求（各字段可选，至少一项；嵌套对象允许部分更新） ─────────────────────────────

// 更新用嵌套 schema：对「对象形状」做 .partial()（在 .default() 之前的纯对象上），允许部分字段更新
const llmConfigShape = z.object({
  base_url: z.string().trim().min(1).max(500).optional(),
  api_key: z.string().trim().min(1).max(500).optional(),
  model: z.string().trim().min(1).max(200).optional()
});
const cozeCredentialsShape = z.object({
  base_url: z.string().trim().min(1).max(500).optional(),
  pat: z.string().trim().min(1).max(1000).optional()
});
const flowiseCredentialsShape = z.object({
  base_url: z.string().trim().min(1).max(500).optional(),
  api_key: z.string().trim().min(1).max(1000).optional()
});
const fastgptCredentialsShape = z.object({
  base_url: z.string().trim().min(1).max(500).optional(),
  api_key: z.string().trim().min(1).max(1000).optional(),
  dataset_id: z.string().trim().min(1).max(200).optional()
});
const n8nCredentialsShape = z.object({
  webhook_url: z.string().trim().min(1).max(500).optional(),
  token: z.string().trim().min(1).max(1000).optional()
});
const platformCredentialsShape = z.object({
  coze: cozeCredentialsShape.optional(),
  flowise: flowiseCredentialsShape.optional(),
  fastgpt: fastgptCredentialsShape.optional(),
  n8n: n8nCredentialsShape.optional()
});

export const updateSiteConfigRequestSchema = z
  .object({
    site_name: z.string().trim().min(1).max(120).optional(),
    site_description: z.string().max(2000).optional(),
    theme: z.enum(['light', 'dark']).optional(),
    llm_config: llmConfigShape.partial().optional(),
    platform_credentials: platformCredentialsShape.partial().optional()
  })
  .refine((value) => Object.keys(value).length > 0, { message: '至少提供一项待更新字段' });
export type UpdateSiteConfigRequest = z.infer<typeof updateSiteConfigRequestSchema>;
