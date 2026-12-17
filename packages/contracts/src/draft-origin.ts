import { z } from 'zod';

// W25b F5 §2.12 草稿可追溯：回答「这段是谁写的」，不复制正文、不保存 prompt。

const id = z.string().uuid();
const timestamp = z.string().datetime();

export const DRAFT_SOURCE_TYPES = ['manual', 'ai_task', 'revision_set', 'import', 'rewrite'] as const;
export const draftSourceTypeSchema = z.enum(DRAFT_SOURCE_TYPES);

export const chapterDraftOriginSchema = z.object({
  id,
  work_id: id,
  chapter_id: id,
  paragraph_pid: z.string().trim().min(1).max(36),
  source_type: draftSourceTypeSchema,
  // 任务 / 修订集 / 导入批次；手工来源为空
  source_id: id.nullable(),
  from_version: z.number().int().nonnegative(),
  to_version: z.number().int().nonnegative(),
  summary: z.string().max(200),
  created_at: timestamp,
  // 当前来源 superseded_at 为空；历史链保留
  superseded_at: timestamp.nullable()
});

// pid 可选：不传返回本章全部当前来源；传了只返回该段当前来源（无记录即「未知」）
export const draftOriginQuerySchema = z.object({
  pid: z.string().trim().min(1).max(36).optional()
});

export const draftOriginListResponseSchema = z.object({
  chapter_id: id,
  origins: z.array(chapterDraftOriginSchema)
});

export const draftOriginHistoryResponseSchema = z.object({
  chapter_id: id,
  paragraph_pid: z.string().trim().min(1).max(36),
  origins: z.array(chapterDraftOriginSchema)
});

export type DraftSourceType = z.infer<typeof draftSourceTypeSchema>;
export type ChapterDraftOrigin = z.infer<typeof chapterDraftOriginSchema>;
export type DraftOriginQuery = z.infer<typeof draftOriginQuerySchema>;
