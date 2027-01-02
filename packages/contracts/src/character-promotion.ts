import { z } from 'zod';
import { appearanceSourceSchema } from './character-temporal';
import {
  KNOWLEDGE_TAG_COUNT_MAX,
  KNOWLEDGE_TAG_NAME_MAX,
  knowledgeTagRefSchema
} from './knowledge';

// RA-4 T05 提升流程 A/B 与查重合并契约（技术方案 §3.1、§3.4；任务规划 T05）。
// 流程 A：novel.characters[] 快照 → 知识库 character 条目，回写 linked_character_id / promoted_at。
// 流程 B：新闻出处（roleMarks / 锚点 / 手动标记）→ 作品 characters 行，不写 linked_character_id。
// 查重：姓名 + 别名在同作者（A）/ 同作品（B）内匹配；命中返回候选，不自动合并。

const id = z.string().uuid();
const timestamp = z.string().datetime();

// ───────────────────────────── 流程 A：快照提升 ─────────────────────────────

/** 提升方式：新建 / 关联已有档案 / 合并到已有档案（不覆盖非空值） */
export const characterPromotionModeSchema = z.enum(['create', 'link_existing', 'merge']);
export type CharacterPromotionMode = z.infer<typeof characterPromotionModeSchema>;

/** 确认面板可改写的字段（P0 白名单；personality 与 background 长度对齐 characterStructuredSchema） */
export const characterPromotionOverridesSchema = z
  .object({
    identity: z.string().trim().max(200).optional(),
    personality: z.array(z.string().trim().min(1).max(200)).max(8).optional(),
    background: z.string().trim().max(400).optional(),
    relationships: z
      .array(
        z
          .object({
            target: z.string().trim().min(1).max(200),
            relation: z.string().trim().min(1).max(200)
          })
          .strict()
      )
      .max(100)
      .optional()
  })
  .strict();
export type CharacterPromotionOverrides = z.infer<typeof characterPromotionOverridesSchema>;

/**
 * 标签写入域（卷 R2 第二部 §3.1 / §7）：
 * - work_id：普通标签（theme / element / 用户手填）写入的作品域；null 表示作者域（全局库）。
 * - entity_work_id：角色名 entity 标签写入的作品域；null 时跳过 entity 自动创建（作者域 entity 不串作品）。
 * 省略时由服务端按来源 novel 的 library_scope / work_id 推导。
 */
export const characterPromotionTagScopeSchema = z
  .object({
    work_id: id.nullable().optional(),
    entity_work_id: id.nullable().optional()
  })
  .strict();
export type CharacterPromotionTagScope = z.infer<typeof characterPromotionTagScopeSchema>;

/** 服务端解析后的标签域（响应回传，两域均为确定值） */
export const characterPromotionResolvedTagScopeSchema = z
  .object({
    work_id: id.nullable(),
    entity_work_id: id.nullable()
  })
  .strict();
export type CharacterPromotionResolvedTagScope = z.infer<typeof characterPromotionResolvedTagScopeSchema>;

// 入参兼容展示名与 slug：服务端统一按 tagSlug() 归一后解析域内既有标签，未命中才按输入值新建。
const promotionTagsSchema = z
  .array(z.string().trim().min(1).max(KNOWLEDGE_TAG_NAME_MAX))
  .max(KNOWLEDGE_TAG_COUNT_MAX);
// 响应是「档案既有标签 ∪ 本次携带」的并集，可能超过单次输入上限，故放宽到两倍。
const promotionResponseTagsSchema = z
  .array(z.string().trim().min(1).max(KNOWLEDGE_TAG_NAME_MAX))
  .max(KNOWLEDGE_TAG_COUNT_MAX * 2);
const promotionResponseTagRefsSchema = z
  .array(knowledgeTagRefSchema)
  .max(KNOWLEDGE_TAG_COUNT_MAX * 2);

/**
 * 提升请求：name 或 character_index 二选一。
 * confirm=false 只返回「将创建的字段」预览与重名候选；confirm=true 才落库。
 * tags 省略时由服务端按细则默认组装（角色名 entity → theme 白名单 → element 共现）。
 */
export const promoteNovelCharacterRequestSchema = z
  .object({
    name: z.string().trim().min(1).max(200).optional(),
    character_index: z.number().int().nonnegative().optional(),
    mode: characterPromotionModeSchema.default('create'),
    existing_character_id: id.optional(),
    overrides: characterPromotionOverridesSchema.optional(),
    tags: promotionTagsSchema.optional(),
    tag_scope: characterPromotionTagScopeSchema.optional(),
    confirm: z.boolean().default(false)
  })
  .strict()
  .refine((value) => value.name !== undefined || value.character_index !== undefined, {
    message: 'name 与 character_index 至少提供一个',
    path: ['name']
  })
  .refine(
    (value) => value.mode === 'create' || value.existing_character_id !== undefined,
    { message: 'link_existing / merge 必须提供 existing_character_id', path: ['existing_character_id'] }
  );
export type PromoteNovelCharacterRequest = z.infer<typeof promoteNovelCharacterRequestSchema>;
/** 调用侧入参：mode / confirm 有默认值，可省略（服务层自行兜底） */
export type PromoteNovelCharacterInput = z.input<typeof promoteNovelCharacterRequestSchema>;

/** 将创建的字段清单（预览与落库共用同一份映射，保证预览可解释） */
export const promoteCharacterFieldsSchema = z.object({
  name: z.string().trim().min(1).max(200),
  identity: z.string().max(200),
  personality: z.array(z.string().trim().max(200)),
  background: z.string().max(20_000),
  relationships: z.array(
    z
      .object({
        target: z.string().trim().min(1).max(200),
        relation: z.string().trim().min(1).max(200)
      })
      .strict()
  )
});
export type PromoteCharacterFields = z.infer<typeof promoteCharacterFieldsSchema>;

/** characterStructuredSchema 的必填项中由快照无法保证的字段，预览阶段显式提示 */
export const promotionMissingFieldSchema = z.enum(['identity', 'personality', 'background']);
export type PromotionMissingField = z.infer<typeof promotionMissingFieldSchema>;

/** 重名候选：匹配姓名或别名（同作者 knowledge character 条目） */
export const promoteNovelCharacterCandidateSchema = z.object({
  character_id: id,
  title: z.string().trim().min(1).max(200),
  name: z.string().trim().min(1).max(200),
  matched_on: z.enum(['name', 'alias'])
});
export type PromoteNovelCharacterCandidate = z.infer<typeof promoteNovelCharacterCandidateSchema>;

export const promoteNovelCharacterPreviewSchema = z.object({
  status: z.literal('preview'),
  novel_id: id,
  character_index: z.number().int().nonnegative(),
  snapshot: z
    .object({
      name: z.string().trim().min(1).max(200),
      description: z.string().max(20_000),
      relationships: z.array(z.string().trim().min(1).max(200)).optional()
    })
    .strict(),
  fields: promoteCharacterFieldsSchema,
  missing_fields: z.array(promotionMissingFieldSchema),
  candidates: z.array(promoteNovelCharacterCandidateSchema),
  current_link: z
    .object({ character_id: id, promoted_at: timestamp.nullable() })
    .strict()
    .nullable(),
  // 标签携带（卷 R2 第二部 §7）：tags 为最终展示名，tag_refs 与 tags 同序并给出 slug/scope/work_id，
  // 用于区分作品域与作者域同名标签；预览阶段同样回传「将写入」清单但不落库。
  tags: promotionResponseTagsSchema,
  tag_refs: promotionResponseTagRefsSchema,
  tag_scope: characterPromotionResolvedTagScopeSchema
});
export type PromoteNovelCharacterPreview = z.infer<typeof promoteNovelCharacterPreviewSchema>;

export const promoteNovelCharacterResultSchema = z.object({
  status: z.literal('promoted'),
  novel_id: id,
  character_index: z.number().int().nonnegative(),
  character_id: id,
  created: z.boolean(),
  promoted_at: timestamp,
  tags: promotionResponseTagsSchema,
  tag_refs: promotionResponseTagRefsSchema,
  tag_scope: characterPromotionResolvedTagScopeSchema
});
export type PromoteNovelCharacterResult = z.infer<typeof promoteNovelCharacterResultSchema>;

// ───────────────────────────── 批量提升（P0-1 前半「批量」） ─────────────────────────────

/**
 * 批量提升请求：仅 create 模式 + 服务端默认标签组装。
 * link_existing / merge 需要逐项人工决策，走单提升接口（重名候选在批量结果里标 duplicate 留给人工）。
 * confirm=false（默认）逐项返回预览（字段清单 / 缺失项 / 重名候选）；confirm=true 才逐项落库。
 * 快照普遍缺 identity / personality——批量确认必须经 `overrides_by_index` 逐项补全
 * 必填字段，缺补的项标 invalid（error = 提升前需补全角色档案必填字段）不落库。
 */
export const promoteNovelCharactersBatchRequestSchema = z
  .object({
    character_indexes: z.array(z.number().int().nonnegative()).min(1).max(50),
    /** 按索引补全必填字段（键为字符串化的 character_index）；与单提升 overrides 同构 */
    overrides_by_index: z.record(z.string(), characterPromotionOverridesSchema).optional(),
    confirm: z.boolean().default(false)
  })
  .strict()
  .refine((value) => new Set(value.character_indexes).size === value.character_indexes.length, {
    message: 'character_indexes 存在重复',
    path: ['character_indexes']
  });
export type PromoteNovelCharactersBatchRequest = z.infer<typeof promoteNovelCharactersBatchRequestSchema>;
/** 调用侧入参：confirm 有默认值，可省略 */
export type PromoteNovelCharactersBatchInput = z.input<typeof promoteNovelCharactersBatchRequestSchema>;

/** 批量单项结果：invalid（索引越界 / 快照缺失）、failed（服务端异常）带 error 说明 */
export const promoteNovelCharactersBatchItemSchema = z.object({
  character_index: z.number().int().nonnegative(),
  status: z.enum(['preview', 'promoted', 'duplicate', 'invalid', 'failed']),
  character_id: id.nullable(),
  created: z.boolean().nullable(),
  name: z.string().max(200).nullable(),
  missing_fields: z.array(promotionMissingFieldSchema),
  candidates: z.array(promoteNovelCharacterCandidateSchema),
  error: z.string().nullable()
});
export type PromoteNovelCharactersBatchItem = z.infer<typeof promoteNovelCharactersBatchItemSchema>;

export const promoteNovelCharactersBatchResponseSchema = z.object({
  novel_id: id,
  results: z.array(promoteNovelCharactersBatchItemSchema),
  promoted: z.number().int().nonnegative(),
  duplicates: z.number().int().nonnegative(),
  invalid: z.number().int().nonnegative(),
  failed: z.number().int().nonnegative()
});
export type PromoteNovelCharactersBatchResponse = z.infer<typeof promoteNovelCharactersBatchResponseSchema>;

// ───────────────────────────── 流程 B：出场建档 ─────────────────────────────

/**
 * 出场建档请求：建作品 characters 行（detached，不写 linked_character_id），
 * 可选同批写入章节出场记录（source 三选一，手动来源 confidence 固定 1）。
 * allow_duplicate=false 时命中同作品重名/别名返回候选，不落库。
 */
export const createCharacterAppearanceRequestSchema = z
  .object({
    name: z.string().trim().min(1).max(60),
    aliases: z.array(z.string().trim().min(1).max(60)).max(10).optional(),
    identity: z.string().trim().max(80).optional(),
    personality: z.string().trim().max(2000).optional(),
    experience: z.string().max(20_000).optional(),
    source: appearanceSourceSchema.default('manual'),
    confidence: z.number().min(0).max(1).optional(),
    chapter_id: id.optional(),
    allow_duplicate: z.boolean().default(false)
  })
  .strict();
export type CreateCharacterAppearanceRequest = z.infer<typeof createCharacterAppearanceRequestSchema>;
/** 调用侧入参：source / allow_duplicate 有默认值，可省略 */
export type CreateCharacterAppearanceInput = z.input<typeof createCharacterAppearanceRequestSchema>;

/** 同作品重名候选 */
export const characterDuplicateCandidateSchema = z.object({
  character_id: id,
  name: z.string().trim().min(1).max(60),
  matched_on: z.enum(['name', 'alias'])
});
export type CharacterDuplicateCandidate = z.infer<typeof characterDuplicateCandidateSchema>;

export const createCharacterAppearanceResultSchema = z.object({
  status: z.enum(['created', 'duplicate']),
  character_id: id.nullable(),
  appearance_id: id.nullable(),
  candidates: z.array(characterDuplicateCandidateSchema)
});
export type CreateCharacterAppearanceResult = z.infer<typeof createCharacterAppearanceResultSchema>;
