import { z } from 'zod';
import {
  characterDossierSchema,
  characterOriginSchema,
  characterViewFiltersSchema,
  duplicateResolutionSchema,
  relationLineStyleSchema
} from './character';

// M3c-2 角色域导入导出契约（F2 §3.5、§4.8；RA-0 T05 §6.4 升 v3）
// 版本化 JSON：v1 为无 anchors 的兼容输入，v3 新增档案链接字段，导出固定写 v3

const id = z.string().uuid();
const timestamp = z.string().datetime();
const localId = z.string().trim().min(1).max(40);
const color = z.string().regex(/^#[0-9a-f]{6}$/i);
const coordinate = z.number().int().min(-1_000_000).max(1_000_000);

// ───────────────────────────── 文件条目 ─────────────────────────────

// RA-0 T05 · 档案链接字段（§3.3 / §6.4）
// profile_overrides / profile_snapshot 形状对齐 §3.3 与 characterDossierSchema，均不含 name
//（name 始终取条目 name 字段）；null 表示把可空字段显式置空（§3.3）
const profileModeSchema = z.enum(['detached', 'linked']);
const profileOverridesSchema = characterDossierSchema.omit({ name: true }).partial().strict();
const profileSnapshotSchema = characterDossierSchema.omit({ name: true }).partial().strict();

const importCharacterSchema = characterDossierSchema.extend({
  local_id: localId,
  aliases: z.array(z.string().trim().min(1).max(60)).max(10).default([]),
  origin: characterOriginSchema.default('manual'),
  // v1/v2 可省略；v3 必填由文件级 superRefine 强制（§6.4：source_character_id 可选）
  profile_mode: profileModeSchema.optional(),
  source_character_id: id.optional(),
  profile_overrides: profileOverridesSchema.optional(),
  profile_snapshot: profileSnapshotSchema.optional()
});

const importRelationTypeSchema = z.object({
  code: z.string().trim().min(1).max(40),
  label: z.string().trim().min(1).max(40),
  group_key: z.string().trim().min(1).max(40),
  group_label: z.string().trim().min(1).max(40),
  directed: z.boolean(),
  reverse_label: z.string().trim().max(40).nullable().optional(),
  is_builtin: z.boolean().default(false)
});

const importRelationSchema = z
  .object({
    source_local_id: localId,
    target_local_id: localId,
    type_code: z.string().trim().min(1).max(40),
    directed: z.boolean(),
    label: z.string().trim().min(1).max(40),
    reverse_label: z.string().trim().max(40).nullable().optional(),
    color: color.optional(),
    line_style: relationLineStyleSchema.default('solid'),
    tag: z.string().trim().min(1).max(40).optional(),
    origin: z.enum(['manual', 'ai', 'import']).default('manual')
  })
  .refine((value) => value.source_local_id !== value.target_local_id, {
    message: '关系两端不能是同一角色',
    path: ['target_local_id']
  });

const importGrowthEventSchema = z.object({
  character_local_id: localId,
  title: z.string().trim().min(1).max(120),
  content: z.string().max(4000).default(''),
  event_time: z.string().trim().max(120).nullable().optional(),
  plot_node_title: z.string().trim().max(120).nullable().optional(),
  chapter_title: z.string().trim().max(200).nullable().optional(),
  // M3c-6 T14：弧光阶段绑定按 local_id 引用同一文件里的 arcs[].stages[].local_id
  arc_stage_local_id: localId.nullable().optional(),
  origin: z.enum(['manual', 'ai', 'import']).default('manual')
});

// M3c-6 T14：角色弧光与阶段（设计 §6.5 / §八）
const importArcStageSchema = z.object({
  local_id: localId,
  name: z.string().trim().min(1).max(40),
  position: z.number().int().min(1).max(7),
  description: z.string().max(200).default('')
});

const importArcSchema = z.object({
  character_local_id: localId,
  name: z.string().trim().min(1).max(80),
  description: z.string().max(500).default(''),
  status: z.enum(['active', 'archived']).default('active'),
  stages: z.array(importArcStageSchema).min(3).max(7)
});

const importViewLayoutItemSchema = z.object({
  character_local_id: localId,
  x: coordinate,
  y: coordinate
});

const importViewSchema = z.object({
  name: z.string().trim().min(1).max(60),
  filters: characterViewFiltersSchema.default({}),
  layout: z.array(importViewLayoutItemSchema).max(500).default([])
});

const importAnchorSchema = z.object({
  character_local_id: localId,
  chapter_id: id,
  paragraph_pid: z.string().uuid(),
  excerpt: z.string().max(120).default(''),
  status: z.enum(['active', 'dismissed', 'invalid']).default('active')
});

// ───────────────────────────── 导入文件 ─────────────────────────────

export const characterImportFileSchema = z
  .object({
    schema_version: z.union([z.literal(1), z.literal(2), z.literal(3)]),
    exported_at: timestamp.optional(),
    work: z
      .object({
        id,
        title: z.string().trim().max(120)
      })
      .strict(),
    relation_types: z.array(importRelationTypeSchema).max(50).default([]),
    characters: z.array(importCharacterSchema).max(500).default([]),
    relations: z.array(importRelationSchema).max(1500).default([]),
    growth_events: z.array(importGrowthEventSchema).max(2000).default([]),
    // v1/v2 无弧光；v3 起携带（缺省按无弧光处理，设计 §九）
    arcs: z.array(importArcSchema).max(500).optional(),
    views: z.array(importViewSchema).max(20).default([]),
    anchors: z.array(importAnchorSchema).max(5000).optional()
  })
  .strict()
  .superRefine((value, ctx) => {
    // RA-0 T05：v3 条目必须携带档案链接字段（source_character_id 可选，§6.4）
    if (value.schema_version === 3) {
      value.characters.forEach((character, index) => {
        for (const key of ['profile_mode', 'profile_overrides', 'profile_snapshot'] as const) {
          if (character[key] === undefined) {
            ctx.addIssue({
              code: z.ZodIssueCode.custom,
              message: `schema_version=3 条目必须包含 ${key}`,
              path: ['characters', index, key]
            });
          }
        }
      });
    }

    const characterIds = new Set<string>();
    for (const character of value.characters) {
      if (characterIds.has(character.local_id)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: `local_id 重复：${character.local_id}`,
          path: ['characters']
        });
      }
      characterIds.add(character.local_id);
    }

    const typeCodes = new Set<string>();
    for (const type of value.relation_types) {
      if (typeCodes.has(type.code)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: `type_code 重复：${type.code}`,
          path: ['relation_types']
        });
      }
      typeCodes.add(type.code);
    }

    value.relations.forEach((relation, index) => {
      if (!characterIds.has(relation.source_local_id) || !characterIds.has(relation.target_local_id)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: 'CHARACTER_IMPORT_DANGLING_REF',
          path: ['relations', index]
        });
      }
    });

    value.growth_events.forEach((event, index) => {
      if (!characterIds.has(event.character_local_id)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: 'CHARACTER_IMPORT_DANGLING_REF',
          path: ['growth_events', index]
        });
      }
    });

    // M3c-6 T14：弧光阶段 local_id 全文件唯一；绑定引用不存在的阶段交由服务层记 warnings
    const stageIds = new Set<string>();
    (value.arcs ?? []).forEach((arc, arcIndex) => {
      if (!characterIds.has(arc.character_local_id)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: 'CHARACTER_IMPORT_DANGLING_REF',
          path: ['arcs', arcIndex]
        });
      }
      arc.stages.forEach((stage, stageIndex) => {
        if (stageIds.has(stage.local_id)) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            message: `弧光阶段 local_id 重复：${stage.local_id}`,
            path: ['arcs', arcIndex, 'stages', stageIndex, 'local_id']
          });
        }
        stageIds.add(stage.local_id);
      });
    });

    value.views.forEach((view, viewIndex) => {
      view.layout.forEach((item, itemIndex) => {
        if (!characterIds.has(item.character_local_id)) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            message: 'CHARACTER_IMPORT_DANGLING_REF',
            path: ['views', viewIndex, 'layout', itemIndex]
          });
        }
      });
    });

    (value.anchors ?? []).forEach((anchor, index) => {
      if (!characterIds.has(anchor.character_local_id)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: 'CHARACTER_IMPORT_DANGLING_REF',
          path: ['anchors', index]
        });
      }
    });
  });

// 导出固定写 v3（RA-0 T05：v1/v2 仍可导入，导出恒为最新版）
export const characterExportFileSchema = characterImportFileSchema.refine(
  (value) => value.schema_version === 3,
  { message: '导出文件必须使用 schema_version=3', path: ['schema_version'] }
);

// ───────────────────────────── 冲突 / 摘要 / 作业 ─────────────────────────────

export const characterImportConflictTypeSchema = z.enum([
  'character_duplicate',
  'dangling_relation',
  'duplicate_relation',
  'unknown_relation_type',
  'view_name_conflict'
]);

export const characterImportConflictMatchSchema = z.object({
  character_id: id,
  name: z.string().trim().min(1).max(60),
  matched_on: z.enum(['name', 'alias'])
});

export const characterImportConflictSchema = z.object({
  type: characterImportConflictTypeSchema,
  local_id: localId.optional(),
  message: z.string().max(200).optional(),
  matches: z.array(characterImportConflictMatchSchema).max(50).optional()
});

// RA-0 T05 §6.4：来源不可用/不存在时转 detached 并用 profile_snapshot 补齐，逐条记入 summary
export const characterImportProfileWarningCodeSchema = z.enum([
  'CHARACTER_PROFILE_SOURCE_NOT_FOUND',
  'CHARACTER_PROFILE_SOURCE_NOT_READY',
  'CHARACTER_PROFILE_SOURCE_MISSING'
]);

export const characterImportProfileWarningSchema = z
  .object({
    local_id: localId,
    code: characterImportProfileWarningCodeSchema,
    message: z.string().max(200)
  })
  .strict();

// M3c-6 T14：弧光导入告警（不阻断导入，不静默丢绑定）
export const characterImportArcWarningCodeSchema = z.enum([
  'CHARACTER_ARC_ACTIVE_CONFLICT',
  'CHARACTER_ARC_STAGE_MISSING'
]);

export const characterImportArcWarningSchema = z
  .object({
    code: characterImportArcWarningCodeSchema,
    message: z.string().max(200)
  })
  .strict();

export const characterImportSummarySchema = z.object({
  characters: z.number().int().nonnegative().default(0),
  relations: z.number().int().nonnegative().default(0),
  growth_events: z.number().int().nonnegative().default(0),
  views: z.number().int().nonnegative().default(0),
  relation_types: z.number().int().nonnegative().default(0),
  anchors: z.number().int().nonnegative().default(0),
  restored_anchors: z.number().int().nonnegative().default(0),
  discarded_anchors: z.number().int().nonnegative().default(0),
  skipped_relations: z.number().int().nonnegative().default(0),
  conflicts: z.number().int().nonnegative().default(0),
  arcs: z.number().int().nonnegative().default(0),
  profile_link_warnings: z.array(characterImportProfileWarningSchema).max(500).default([]),
  arc_warnings: z.array(characterImportArcWarningSchema).max(500).default([])
});

export const characterImportResolutionSchema = z
  .object({
    local_id: localId,
    action: duplicateResolutionSchema,
    target_character_id: id.optional()
  })
  .superRefine((value, ctx) => {
    if (value.action === 'merge' && !value.target_character_id) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'merge 必须指定 target_character_id',
        path: ['target_character_id']
      });
    }
  });

export const characterImportPreviewResponseSchema = z.object({
  preview_job_id: id,
  summary: characterImportSummarySchema,
  conflicts: z.array(characterImportConflictSchema)
});

export const characterImportCommitRequestSchema = z
  .object({
    preview_job_id: id,
    idempotency_key: z.string().trim().min(1).max(128),
    mode: z.enum(['merge', 'replace']),
    confirm_overwrite: z.boolean().default(false),
    file: characterImportFileSchema,
    resolutions: z.array(characterImportResolutionSchema).max(500).default([])
  })
  .superRefine((value, ctx) => {
    if (value.mode === 'replace' && !value.confirm_overwrite) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: '覆盖导入必须显式确认',
        path: ['confirm_overwrite']
      });
    }
  });

export const characterPortabilityJobKindSchema = z.enum(['import_preview', 'import_commit', 'export']);
export const characterPortabilityJobStatusSchema = z.enum(['succeeded', 'failed']);
export const characterPortabilityModeSchema = z.enum(['merge', 'replace']);

export const characterPortabilityJobSchema = z.object({
  id,
  work_id: id,
  kind: characterPortabilityJobKindSchema,
  status: characterPortabilityJobStatusSchema,
  schema_version: z.number().int().positive(),
  mode: characterPortabilityModeSchema.nullable(),
  idempotency_key: z.string().trim().max(128).nullable(),
  summary: z.record(z.unknown()),
  conflicts: z.array(characterImportConflictSchema),
  error: z.record(z.unknown()).nullable(),
  created_at: timestamp,
  finished_at: timestamp.nullable()
});

// 查询串布尔值：兼容 "true"/"false"/"1"/"0"
const queryBoolean = (defaultValue: boolean) =>
  z.preprocess((value) => {
    if (typeof value === 'string') return value === 'true' || value === '1';
    return value;
  }, z.boolean().optional().default(defaultValue));

export const characterExportQuerySchema = z.object({
  include_archived: queryBoolean(true),
  include_anchors: queryBoolean(true)
});

// ───────────────────────────── 类型导出 ─────────────────────────────

export type CharacterImportFile = z.infer<typeof characterImportFileSchema>;
export type CharacterExportFile = z.infer<typeof characterExportFileSchema>;
export type CharacterImportConflict = z.infer<typeof characterImportConflictSchema>;
export type CharacterImportSummary = z.infer<typeof characterImportSummarySchema>;
export type CharacterImportProfileWarning = z.infer<typeof characterImportProfileWarningSchema>;
export type CharacterImportArcWarning = z.infer<typeof characterImportArcWarningSchema>;
export type CharacterImportCommitRequest = z.infer<typeof characterImportCommitRequestSchema>;
export type CharacterPortabilityJob = z.infer<typeof characterPortabilityJobSchema>;
