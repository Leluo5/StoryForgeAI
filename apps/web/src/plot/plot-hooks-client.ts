import { z } from 'zod';
import {
  chapterHookCheckupResponseSchema,
  chapterHookCreateRequestSchema,
  chapterHookListQuerySchema,
  chapterHookPatchRequestSchema,
  chapterHookSchema,
  type ChapterHook,
  type ChapterHookCheckupResponse,
  type ChapterHookCreateRequest,
  type ChapterHookListQuery,
  type ChapterHookPatchRequest
} from '@storyforge/contracts';
import { apiRequest } from '../api/client';

// M3c-6 T03 章末钩子前端 API 封装（技术方案 §六.4 钩子面板 / §6.1–6.3 三入口）。
// 复用 apiRequest（CSRF、错误包络、Zod 输出校验）；按端点响应形状包装解析。
// 保存只写 chapter_hooks，绝不调用 writer/saveChange（完成标准：保存不触发章节版本）。

const part = encodeURIComponent;
const json = (method: string, body: unknown): RequestInit => ({ method, body: JSON.stringify(body) });

const hooksResultSchema = z.object({ hooks: z.array(chapterHookSchema) });
const hookResultSchema = z.object({ hook: chapterHookSchema });
const deleteResultSchema = z.object({ deleted: z.boolean() });

export interface PlotHooksClient {
  /** 列出本章钩子（GET .../chapters/:chapterId/hooks），按 slot 升序 */
  listChapterHooks(workId: string, chapterId: string): Promise<{ hooks: ChapterHook[] }>;
  /** 新建本章钩子（POST .../chapters/:chapterId/hooks），slot 由服务端分配 */
  createChapterHook(
    workId: string,
    chapterId: string,
    input: z.input<typeof chapterHookCreateRequestSchema>
  ): Promise<{ hook: ChapterHook }>;
  /** 修改钩子（PATCH .../hooks/:hookId）：状态机 / 回收章节服务端校验 */
  patchChapterHook(
    workId: string,
    chapterId: string,
    hookId: string,
    patch: z.input<typeof chapterHookPatchRequestSchema>
  ): Promise<{ hook: ChapterHook }>;
  /** 删除钩子（DELETE .../hooks/:hookId） */
  deleteChapterHook(workId: string, chapterId: string, hookId: string): Promise<{ deleted: boolean }>;
  /** 作品级钩子列表（GET /works/:workId/hooks），支持 status / type / strength 过滤 */
  listWorkHooks(workId: string, query?: ChapterHookListQuery): Promise<{ hooks: ChapterHook[] }>;
  /** 节奏与回收体检（GET /works/:workId/hooks/checkup），只读 */
  checkupWorkHooks(workId: string): Promise<ChapterHookCheckupResponse>;
}

function hookRoot(workId: string): string {
  return `/api/v1/works/${part(workId)}/hooks`;
}

function chapterHooksRoot(workId: string, chapterId: string): string {
  return `/api/v1/works/${part(workId)}/chapters/${part(chapterId)}/hooks`;
}

export const plotHooksClient: PlotHooksClient = {
  listChapterHooks(workId, chapterId) {
    return apiRequest(chapterHooksRoot(workId, chapterId), hooksResultSchema);
  },
  createChapterHook(workId, chapterId, input) {
    return apiRequest(
      chapterHooksRoot(workId, chapterId),
      hookResultSchema,
      json('POST', chapterHookCreateRequestSchema.parse(input))
    );
  },
  patchChapterHook(workId, chapterId, hookId, patch) {
    return apiRequest(
      `${chapterHooksRoot(workId, chapterId)}/${part(hookId)}`,
      hookResultSchema,
      json('PATCH', chapterHookPatchRequestSchema.parse(patch))
    );
  },
  deleteChapterHook(workId, chapterId, hookId) {
    return apiRequest(
      `${chapterHooksRoot(workId, chapterId)}/${part(hookId)}`,
      deleteResultSchema,
      { method: 'DELETE' }
    );
  },
  listWorkHooks(workId, query) {
    const search = query ? `?${new URLSearchParams(
      Object.fromEntries(
        Object.entries(query)
          .filter(([, value]) => value !== undefined)
          .map(([key, value]) => [key, String(value)])
      )
    ).toString()}` : '';
    return apiRequest(`${hookRoot(workId)}${search}`, hooksResultSchema);
  },
  checkupWorkHooks(workId) {
    return apiRequest(`${hookRoot(workId)}/checkup`, chapterHookCheckupResponseSchema);
  }
};
