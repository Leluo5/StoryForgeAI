import { timelineResponseSchema, type TimelineQuery, type TimelineResponse } from '@storyforge/contracts';
import { apiRequest } from '../api/client';

// W25a F2 §2.9 时间线前端 API 封装：只读，不改章节/节点。

const part = encodeURIComponent;

export interface TimelineClient {
  get(workId: string, query?: TimelineQuery): Promise<TimelineResponse>;
}

export const timelineClient: TimelineClient = {
  get(workId, query) {
    const params = new URLSearchParams();
    if (query?.fromChapter) params.set('fromChapter', query.fromChapter);
    if (query?.toChapter) params.set('toChapter', query.toChapter);
    if (query?.fromPosition !== undefined) params.set('fromPosition', String(query.fromPosition));
    if (query?.toPosition !== undefined) params.set('toPosition', String(query.toPosition));
    if (query?.kinds) params.set('kinds', query.kinds);
    if (query?.characterId) params.set('characterId', query.characterId);
    const qs = params.toString();
    return apiRequest(`/api/v1/works/${part(workId)}/timeline${qs ? `?${qs}` : ''}`, timelineResponseSchema);
  }
};
