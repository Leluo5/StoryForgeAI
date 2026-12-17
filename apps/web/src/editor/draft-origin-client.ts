import { z } from 'zod';
import {
  chapterDraftOriginSchema,
  draftOriginHistoryResponseSchema,
  draftOriginListResponseSchema,
  type ChapterDraftOrigin
} from '@storyforge/contracts';
import { apiRequest } from '../api/client';

// W25b F5 §2.12 草稿来源前端 API 封装（只读；回滚走版本）。
// 开关 plot.draftTrace 默认关：后端 404，调用方先判开关。

const part = encodeURIComponent;
const listResultSchema = draftOriginListResponseSchema.or(
  z.object({ chapter_id: z.string(), origins: z.array(chapterDraftOriginSchema) })
);

export interface DraftOriginClient {
  /** 当前来源：不传 pid 返回本章全部；传 pid 只返回该段 */
  list(workId: string, chapterId: string, pid?: string): Promise<{ chapter_id: string; origins: ChapterDraftOrigin[] }>;
  /** 历史链（含被替代记录） */
  history(
    workId: string,
    chapterId: string,
    pid: string
  ): Promise<{ chapter_id: string; paragraph_pid: string; origins: ChapterDraftOrigin[] }>;
}

export const draftOriginClient: DraftOriginClient = {
  list(workId, chapterId, pid) {
    const suffix = pid ? `?pid=${part(pid)}` : '';
    return apiRequest(
      `/api/v1/works/${part(workId)}/chapters/${part(chapterId)}/draft-origins${suffix}`,
      listResultSchema
    );
  },
  history(workId, chapterId, pid) {
    return apiRequest(
      `/api/v1/works/${part(workId)}/chapters/${part(chapterId)}/draft-origins/${part(pid)}/history`,
      draftOriginHistoryResponseSchema
    );
  }
};
