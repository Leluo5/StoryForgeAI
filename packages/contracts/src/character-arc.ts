import { z } from 'zod';
import { characterGrowthEventSchema } from './character';

// M3c-6 T14 角色弧光契约（角色弧光绑定设计 §5.1）
// - 每角色最多一条 active 弧光；阶段 3–7 个，position 1–7
// - 阶段以整表替换（PUT）提交，position 由数组顺序决定
// - 成长事件的 arc_stage_id 在 character.ts 扩展；体检问题统一带 code / severity / 对象 id

const id = z.string().uuid();
const timestamp = z.string().datetime();

export const CHARACTER_ARC_MIN_STAGES = 3;
export const CHARACTER_ARC_MAX_STAGES = 7;
export const CHARACTER_ARC_DEFAULT_STAGE_NAMES = ['起点', '转折', '低谷', '觉醒', '终局'] as const;

export const characterArcStatusSchema = z.enum(['active', 'archived']);
export const characterArcIssueCodeSchema = z.enum(['A-01', 'A-02', 'A-03', 'A-04', 'A-05']);
export const characterArcIssueSeveritySchema = z.enum(['error', 'warning', 'info']);

// ───────────────────────────── 弧光与阶段 ─────────────────────────────

export const characterArcStageSchema = z
  .object({
    id,
    name: z.string().trim().min(1).max(40),
    position: z.number().int().min(1).max(CHARACTER_ARC_MAX_STAGES),
    description: z.string().max(200)
  })
  .strict();

export const characterArcSchema = z
  .object({
    id,
    character_id: id,
    name: z.string().trim().min(1).max(80),
    description: z.string().max(500),
    status: characterArcStatusSchema,
    stages: z
      .array(characterArcStageSchema)
      .min(CHARACTER_ARC_MIN_STAGES)
      .max(CHARACTER_ARC_MAX_STAGES),
    created_at: timestamp,
    updated_at: timestamp
  })
  .strict();

// 阶段输入：带 id 表示复用现有阶段（改名 / 改说明 / 改位置），不带 id 表示新增
export const characterArcStageInputSchema = z
  .object({
    id: id.optional(),
    name: z.string().trim().min(1).max(40),
    description: z.string().max(200).default('')
  })
  .strict();

export const createCharacterArcRequestSchema = z
  .object({
    name: z.string().trim().min(1).max(80),
    description: z.string().max(500).default(''),
    // 不传时服务端按五阶段默认模板创建（设计 §6.1）
    stages: z
      .array(characterArcStageInputSchema)
      .min(CHARACTER_ARC_MIN_STAGES)
      .max(CHARACTER_ARC_MAX_STAGES)
      .optional()
  })
  .strict();

export const updateCharacterArcRequestSchema = z
  .object({
    name: z.string().trim().min(1).max(80).optional(),
    description: z.string().max(500).optional(),
    // 仅支持归档；已归档弧光再归档返回 409（设计 §5.2）
    status: z.literal('archived').optional()
  })
  .strict()
  .refine(
    (value) => value.name !== undefined || value.description !== undefined || value.status !== undefined,
    { message: '至少修改一项', path: ['name'] }
  );

export const replaceCharacterArcStagesRequestSchema = z
  .object({
    stages: z
      .array(characterArcStageInputSchema)
      .min(CHARACTER_ARC_MIN_STAGES)
      .max(CHARACTER_ARC_MAX_STAGES)
  })
  .strict();

// ───────────────────────────── 体检 ─────────────────────────────

export const characterArcIssueSchema = z
  .object({
    code: characterArcIssueCodeSchema,
    severity: characterArcIssueSeveritySchema,
    character_id: id,
    arc_id: id,
    stage_id: id.nullable(),
    event_id: id.nullable(),
    message: z.string().min(1)
  })
  .strict();

export const characterArcCheckupSummarySchema = z.object({
  total: z.number().int().nonnegative(),
  errors: z.number().int().nonnegative(),
  warnings: z.number().int().nonnegative(),
  infos: z.number().int().nonnegative()
});

export const characterArcCheckupResponseSchema = z.object({
  issues: z.array(characterArcIssueSchema),
  summary: characterArcCheckupSummarySchema
});

export const characterArcCheckupQuerySchema = z.object({
  character_id: id.optional()
});

// ───────────────────────────── 响应 ─────────────────────────────

export const characterArcDetailResponseSchema = z.object({
  arc: characterArcSchema,
  events: z.array(characterGrowthEventSchema)
});

// 节点反查（设计 §7.3）：哪个角色在该节点推进了哪个阶段
export const plotNodeCharacterProgressItemSchema = z
  .object({
    character_id: id,
    character_name: z.string().trim().min(1).max(60),
    arc_id: id,
    stage_id: id,
    stage_name: z.string().trim().min(1).max(40),
    stage_position: z.number().int().min(1).max(CHARACTER_ARC_MAX_STAGES),
    event_id: id,
    event_title: z.string().trim().min(1).max(120)
  })
  .strict();

export const plotNodeCharacterProgressResponseSchema = z.object({
  items: z.array(plotNodeCharacterProgressItemSchema)
});

// ───────────────────────────── 类型导出 ─────────────────────────────

export type CharacterArcStatus = z.infer<typeof characterArcStatusSchema>;
export type CharacterArcStage = z.infer<typeof characterArcStageSchema>;
export type CharacterArc = z.infer<typeof characterArcSchema>;
export type CharacterArcStageInput = z.infer<typeof characterArcStageInputSchema>;
export type CreateCharacterArcRequest = z.infer<typeof createCharacterArcRequestSchema>;
export type UpdateCharacterArcRequest = z.infer<typeof updateCharacterArcRequestSchema>;
export type ReplaceCharacterArcStagesRequest = z.infer<typeof replaceCharacterArcStagesRequestSchema>;
export type CharacterArcIssueCode = z.infer<typeof characterArcIssueCodeSchema>;
export type CharacterArcIssue = z.infer<typeof characterArcIssueSchema>;
export type CharacterArcCheckupSummary = z.infer<typeof characterArcCheckupSummarySchema>;
export type CharacterArcCheckupResponse = z.infer<typeof characterArcCheckupResponseSchema>;
export type CharacterArcDetailResponse = z.infer<typeof characterArcDetailResponseSchema>;
export type PlotNodeCharacterProgressItem = z.infer<typeof plotNodeCharacterProgressItemSchema>;
