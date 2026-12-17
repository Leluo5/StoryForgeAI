import { z } from 'zod';
import {
  chapterBatchRequestSchema,
  chapterBatchResponseSchema,
  chapterContextResponseSchema,
  chapterInputSchema,
  chapterMetaPatchRequestSchema,
  chapterMetaResponseSchema,
  chapterStagePatchRequestSchema,
  chapterStagePatchResponseSchema,
  workImportRequestSchema,
  workImportResponseSchema,
  chapterSchema,
  chapterSearchResponseSchema,
  chapterSummarySchema,
  createWorkRequestSchema,
  createWorkResponseSchema,
  reorderRequestSchema,
  saveChangeRequestSchema,
  saveChangeResponseSchema,
  treeResponseSchema,
  updateWorkRequestSchema,
  volumeInputSchema,
  volumeSchema,
  workNavigationResponseSchema,
  workSchema,
  type Chapter,
  type ChapterBatchRequest,
  type ChapterBatchResponse,
  type ChapterContextResponse,
  type ChapterMetaPatchRequest,
  type ChapterMetaResponse,
  type ChapterSearchResponse,
  type ChapterStagePatchRequest,
  type ChapterStagePatchResponse,
  type ChapterSummary,
  type CreateWorkRequest,
  type CreateWorkResponse,
  type SaveChangeRequest,
  type SaveChangeResponse,
  type TreeResponse,
  type UpdateWorkRequest,
  type Volume,
  type Work,
  type WorkImportRequest,
  type WorkImportResponse,
  type WorkNavigationResponse
} from '@storyforge/contracts';
import { apiRequest } from '../api/client';

const root = '/api/v1/works';
const part = encodeURIComponent;
const json = (method: string, body: unknown): RequestInit => ({ method, body: JSON.stringify(body) });

export function listWorks(query = ''): Promise<Work[]> {
  return apiRequest(`${root}?q=${encodeURIComponent(query)}`, z.array(workSchema));
}
export function createWork(input: CreateWorkRequest): Promise<CreateWorkResponse> {
  return apiRequest(root, createWorkResponseSchema, json('POST', createWorkRequestSchema.parse(input)));
}
export function updateWork(workId: string, input: UpdateWorkRequest): Promise<Work> {
  return apiRequest(`${root}/${part(workId)}`, workSchema, json('PATCH', updateWorkRequestSchema.parse(input)));
}
export function getTree(workId: string): Promise<TreeResponse> {
  return apiRequest(`${root}/${part(workId)}/tree`, treeResponseSchema);
}
export function createVolume(workId: string, input: { title: string }): Promise<Volume> {
  return apiRequest(`${root}/${part(workId)}/volumes`, volumeSchema, json('POST', volumeInputSchema.parse(input)));
}
export function renameVolume(workId: string, volumeId: string, input: { title: string }): Promise<Volume> {
  return apiRequest(`${root}/${part(workId)}/volumes/${part(volumeId)}`, volumeSchema, json('PATCH', volumeInputSchema.parse(input)));
}
export function reorderVolumes(workId: string, orderedIds: string[]): Promise<Volume[]> {
  return apiRequest(`${root}/${part(workId)}/volumes/order`, z.array(volumeSchema),
    json('PUT', reorderRequestSchema.parse({ ordered_ids: orderedIds })));
}
export function createChapter(workId: string, volumeId: string, input: { title: string }): Promise<Chapter> {
  return apiRequest(`${root}/${part(workId)}/volumes/${part(volumeId)}/chapters`, chapterSchema,
    json('POST', chapterInputSchema.parse(input)));
}
export function renameChapter(workId: string, chapterId: string, input: { title: string }): Promise<ChapterSummary> {
  return apiRequest(`${root}/${part(workId)}/chapters/${part(chapterId)}`, chapterSummarySchema,
    json('PATCH', chapterInputSchema.parse(input)));
}
export function reorderChapters(workId: string, volumeId: string, orderedIds: string[]): Promise<ChapterSummary[]> {
  return apiRequest(`${root}/${part(workId)}/volumes/${part(volumeId)}/chapters/order`, z.array(chapterSummarySchema),
    json('PUT', reorderRequestSchema.parse({ ordered_ids: orderedIds })));
}
export function getChapter(workId: string, chapterId: string): Promise<Chapter> {
  return apiRequest(`${root}/${part(workId)}/chapters/${part(chapterId)}`, chapterSchema);
}
export function saveChange(workId: string, chapterId: string, input: SaveChangeRequest): Promise<SaveChangeResponse> {
  return apiRequest(`${root}/${part(workId)}/chapters/${part(chapterId)}/changes`, saveChangeResponseSchema,
    json('POST', saveChangeRequestSchema.parse(input)));
}

// ── W21 章节导航 ───────────────────────────────────────────────────────────

export function getNavigation(workId: string): Promise<WorkNavigationResponse> {
  return apiRequest(`${root}/${part(workId)}/navigation`, workNavigationResponseSchema);
}
export function updateChapterMeta(
  workId: string,
  chapterId: string,
  input: ChapterMetaPatchRequest
): Promise<ChapterMetaResponse> {
  return apiRequest(`${root}/${part(workId)}/chapters/${part(chapterId)}/meta`, chapterMetaResponseSchema,
    json('PATCH', chapterMetaPatchRequestSchema.parse(input)));
}
export function searchChapters(workId: string, query: string, limit = 50): Promise<ChapterSearchResponse> {
  const params = new URLSearchParams({ q: query, limit: String(limit) });
  return apiRequest(`${root}/${part(workId)}/search?${params.toString()}`, chapterSearchResponseSchema);
}
export function batchChapters(workId: string, input: ChapterBatchRequest): Promise<ChapterBatchResponse> {
  return apiRequest(`${root}/${part(workId)}/chapters/batch`, chapterBatchResponseSchema,
    json('PATCH', chapterBatchRequestSchema.parse(input)));
}
export function getChapterContext(workId: string, chapterId: string): Promise<ChapterContextResponse> {
  return apiRequest(`${root}/${part(workId)}/chapters/${part(chapterId)}/context`, chapterContextResponseSchema);
}

// ── W19 工作台六项 ─────────────────────────────────────────────────────────

export function patchChapterStage(
  workId: string,
  chapterId: string,
  input: ChapterStagePatchRequest
): Promise<ChapterStagePatchResponse> {
  return apiRequest(`${root}/${part(workId)}/chapters/${part(chapterId)}/stage`, chapterStagePatchResponseSchema,
    json('PATCH', chapterStagePatchRequestSchema.parse(input)));
}
export function importMarkdown(workId: string, input: WorkImportRequest): Promise<WorkImportResponse> {
  return apiRequest(`${root}/${part(workId)}/import/markdown`, workImportResponseSchema,
    json('POST', workImportRequestSchema.parse(input)));
}
