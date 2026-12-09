import { z } from 'zod';
import { characterProfileSourceSchema } from './character';

// RA-1 T04 人设压缩卡契约（技术方案 §4.4）
// 独立文件：需要 characterProfileSourceSchema（character.ts），
// 服务端与契约类型对齐（CharacterProfileSource）

const id = z.string().uuid();

export const profileCardVariantSchema = z.enum(['normal', 'focus']);
export type ProfileCardVariant = z.infer<typeof profileCardVariantSchema>;

export const profileCardMetaSchema = z
  .object({
    fields_used: z.array(z.string()),
    truncated_fields: z.array(z.string()),
    template_version: z.string().min(1),
    relation_ids: z.array(z.string())
  })
  .passthrough();
export type ProfileCardMetaContract = z.infer<typeof profileCardMetaSchema>;

export const characterCardSchema = z
  .object({
    // fallback=true（写表失败）时卡片未持久化，无行 id
    id: id.or(z.literal('')),
    character_id: id,
    variant: profileCardVariantSchema,
    card_version: z.string().min(1).max(32),
    content: z.string(),
    length: z.number().int().nonnegative(),
    meta: profileCardMetaSchema,
    profile_source: characterProfileSourceSchema,
    fallback: z.boolean(),
    generated_at: z.string().nullable()
  })
  .strict();
export type CharacterCard = z.infer<typeof characterCardSchema>;

/** 单卡查询：variant 缺省 normal */
export const characterCardQuerySchema = z
  .object({
    variant: profileCardVariantSchema.default('normal')
  })
  .strict();
export type CharacterCardQuery = z.infer<typeof characterCardQuerySchema>;

/** 批量取卡查询：ids 逗号分隔，1–50 个 uuid（技术方案 §4.1 上限 50） */
export const characterCardsQuerySchema = z
  .object({
    ids: z
      .string()
      .trim()
      .min(1)
      .transform((value) =>
        value
          .split(',')
          .map((item) => item.trim())
          .filter(Boolean)
      )
      .pipe(z.array(id).min(1).max(50)),
    variant: profileCardVariantSchema.default('normal')
  })
  .strict();
export type CharacterCardsQuery = z.infer<typeof characterCardsQuerySchema>;

/** 批量响应：按 character_id 的 Map；缺失（不存在 / 跨作品）单独列出 */
export const characterCardsResponseSchema = z
  .object({
    cards: z.record(characterCardSchema),
    missing: z.array(id)
  })
  .strict();
export type CharacterCardsResponse = z.infer<typeof characterCardsResponseSchema>;

export const characterCardPreviewResponseSchema = z
  .object({
    preview: z.literal(true),
    card: characterCardSchema
  })
  .strict();
export type CharacterCardPreviewResponse = z.infer<typeof characterCardPreviewResponseSchema>;
