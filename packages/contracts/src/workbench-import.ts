import { z } from 'zod';
import { chapterSummarySchema } from './writing';

// ============================================================================
// W19 T08 · 工作台 Markdown / 大纲拖入导入契约
// 依据：docs/01-产品与设计/工作台强化设计.md §七；A-5 补齐知识引用块（M-Ed-7 补充切片）。
// 边界：
//   - 解析与预览在前端完成（本地纯函数，不改动正文）；落库由服务端单事务完成，
//     失败整体回滚，不产生「半章」。
//   - 只导入标题与正文；不写锚点、不改既有章节顺序，新卷排在现有卷之后。
//   - 知识引用块标记 `[[kb:条目标题]]`：服务端按标题归一后匹配知识条目，
//     命中则落 `knowledge_text_citations` 并从正文移除标记；未命中保留原文，
//     在响应的 `unresolved_citations` 里回报标题。
// ============================================================================

/** 单次导入上限：卷数 / 每卷章数 / 单章正文字符 / 整批正文字符 */
export const WORK_IMPORT_MAX_VOLUMES = 50;
export const WORK_IMPORT_MAX_CHAPTERS_PER_VOLUME = 200;
export const WORK_IMPORT_MAX_CHAPTER_CHARS = 200_000;
export const WORK_IMPORT_MAX_TOTAL_CHARS = 2_000_000;

export const workImportChapterSchema = z.object({
  title: z.string().trim().min(1).max(200),
  markdown: z.string().max(WORK_IMPORT_MAX_CHAPTER_CHARS)
});
export type WorkImportChapter = z.infer<typeof workImportChapterSchema>;

export const workImportVolumeSchema = z.object({
  title: z.string().trim().min(1).max(120),
  chapters: z.array(workImportChapterSchema).min(1).max(WORK_IMPORT_MAX_CHAPTERS_PER_VOLUME)
});
export type WorkImportVolume = z.infer<typeof workImportVolumeSchema>;

export const workImportRequestSchema = z.object({
  volumes: z.array(workImportVolumeSchema).min(1).max(WORK_IMPORT_MAX_VOLUMES),
  /** 预览：只算不写；前端默认先 true 再让作者确认 */
  dry_run: z.boolean().default(false)
}).refine(
  (value) => value.volumes.reduce(
    (total, volume) => total + volume.chapters.reduce((sum, chapter) => sum + chapter.markdown.length, 0),
    0
  ) <= WORK_IMPORT_MAX_TOTAL_CHARS,
  '整批正文超出上限'
);
export type WorkImportRequest = z.infer<typeof workImportRequestSchema>;

export const workImportPreviewVolumeSchema = z.object({
  title: z.string(),
  chapters: z.array(z.object({
    title: z.string(),
    characters: z.number().int().nonnegative()
  }))
});
export type WorkImportPreviewVolume = z.infer<typeof workImportPreviewVolumeSchema>;

export const workImportPreviewSchema = z.object({
  volume_count: z.number().int().nonnegative(),
  chapter_count: z.number().int().nonnegative(),
  characters: z.number().int().nonnegative(),
  volumes: z.array(workImportPreviewVolumeSchema),
  /** A-5：已解析的知识引用块数量（未命中的标记不计入，保留原文） */
  citation_count: z.number().int().nonnegative().default(0)
});
export type WorkImportPreview = z.infer<typeof workImportPreviewSchema>;

export const workImportResponseSchema = z.object({
  dry_run: z.boolean(),
  preview: workImportPreviewSchema,
  created_volume_ids: z.array(z.string().uuid()),
  created_chapter_ids: z.array(z.string().uuid()),
  /** 导入后的章节摘要（按卷序 + 章序） */
  created_chapters: z.array(chapterSummarySchema),
  /** A-5：本次落库的知识引用数（按「条目 + 章节 + 段落」去重后的行数） */
  citation_count: z.number().int().nonnegative().default(0),
  /** A-5：未匹配到知识条目的标记标题（正文保留原标记，便于作者修正） */
  unresolved_citations: z.array(z.string()).default([])
});
export type WorkImportResponse = z.infer<typeof workImportResponseSchema>;
