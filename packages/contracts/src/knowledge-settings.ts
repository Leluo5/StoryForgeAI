import { z } from 'zod';

// ============================================================================
// D-6 作者级「信任自动标」设置契约（接口契约 §5.7.5）
//
// - 作用域：作者级偏好（每作者一份），默认 **off**；不是运行态灰度开关。
// - 行为：仅影响 `kb.auto_tag`——on 时 Job 成功后自动 apply 一次（`tag_mode=merge_empty_only`）；
//   off 时保持人工 apply。不作用于 `kb.link_suggest` / `kb.consistency_check`。
// - 存储：复用作者级设置表 `site_config` 的布尔列 `trust_auto_tag`（迁移 1762800003400）。
// - API：`GET/PUT /api/v1/knowledge/settings`（SessionGuard + 写操作 CsrfGuard，只读写本人）。
// ============================================================================

/** 逻辑设置键（文档与审计口径；与功能常量注册表 `knowledge.*` 无关） */
export const KNOWLEDGE_TRUST_AUTO_TAG_KEY = 'settings.knowledge.trust_auto_tag' as const;

/** 默认值：off（关闭时只建议、不自动写标签） */
export const KNOWLEDGE_TRUST_AUTO_TAG_DEFAULT = false;

/** 自动 apply 的唯一合并方式：只填空，不覆盖已有（人工）标签；禁止因本开关使用 replace */
export const KNOWLEDGE_TRUST_AUTO_TAG_TAG_MODE = 'merge_empty_only' as const;

/** 设置写入审计动作（target_type=site_config，detail 含 key/old/new） */
export const KNOWLEDGE_SETTINGS_AUDIT_ACTION = 'knowledge_settings_update' as const;

/** 自动 apply 审计的 operator 口径（作者侧无人工操作，记 system） */
export const KNOWLEDGE_TRUST_AUTO_TAG_APPLY_OPERATOR = 'system' as const;

/** 当前作者的生效设置（未写入过时为默认值，不落库生成） */
export const knowledgeSettingsSchema = z
  .object({
    trust_auto_tag: z.boolean()
  })
  .strict();
export type KnowledgeSettings = z.infer<typeof knowledgeSettingsSchema>;

/** PUT 请求：单字段整体覆盖（幂等；重复写同值不产生新审计） */
export const updateKnowledgeSettingsRequestSchema = z
  .object({
    trust_auto_tag: z.boolean()
  })
  .strict();
export type UpdateKnowledgeSettingsRequest = z.infer<typeof updateKnowledgeSettingsRequestSchema>;
