import { z } from 'zod';
import { appearanceSourceSchema } from './character-temporal';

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
 * 提升请求：name 或 character_index 二选一。
 * confirm=false 只返回「将创建的字段」预览与重名候选；confirm=true 才落库。
 */
export const promoteNovelCharacterRequestSchema = z
  .object({
    name: z.string().trim().min(1).max(200).optional(),
    character_index: z.number().int().nonnegative().optional(),
    mode: characterPromotionModeSchema.default('create'),
    existing_character_id: id.optional(),
    overrides: characterPromotionOverridesSchema.optional(),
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
    .nullable()
});
export type PromoteNovelCharacterPreview = z.infer<typeof promoteNovelCharacterPreviewSchema>;

export const promoteNovelCharacterResultSchema = z.object({
  status: z.literal('promoted'),
  novel_id: id,
  character_index: z.number().int().nonnegative(),
  character_id: id,
  created: z.boolean(),
  promoted_at: timestamp
});
export type PromoteNovelCharacterResult = z.infer<typeof promoteNovelCharacterResultSchema>;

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
