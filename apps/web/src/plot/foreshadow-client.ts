import { z } from 'zod';
import {
  foreshadowCreateRequestSchema,
  foreshadowEventCreateRequestSchema,
  foreshadowEventSchema,
  foreshadowListQuerySchema,
  foreshadowPatchRequestSchema,
  foreshadowSchema,
  type Foreshadow,
  type ForeshadowEvent,
  type ForeshadowListQuery
} from '@storyforge/contracts';
import { apiRequest } from '../api/client';

// W25a F1 §2.8 伏笔台账前端 API 封装：只落 plot_foreshadows / plot_foreshadow_events，
// 不触发章节版本，不写正文。

const part = encodeURIComponent;
const json = (method: string, body: unknown): RequestInit => ({ method, body: JSON.stringify(body) });

const listResultSchema = z.object({
  foreshadows: z.array(foreshadowSchema),
  total: z.number().int().nonnegative(),
  limit: z.number().int().positive()
});
const mutationResultSchema = z.object({ foreshadow: foreshadowSchema, event: foreshadowEventSchema });
const foreshadowResultSchema = z.object({ foreshadow: foreshadowSchema });
const eventsResultSchema = z.object({ events: z.array(foreshadowEventSchema) });
const deletedResultSchema = z.object({ deleted: z.boolean() });

export interface ForeshadowClient {
  list(
    workId: string,
    query?: ForeshadowListQuery
  ): Promise<{ foreshadows: Foreshadow[]; total: number; limit: number }>;
  create(
    workId: string,
    input: z.input<typeof foreshadowCreateRequestSchema>
  ): Promise<{ foreshadow: Foreshadow; event: ForeshadowEvent }>;
  patch(
    workId: string,
    foreshadowId: string,
    patch: z.input<typeof foreshadowPatchRequestSchema>
  ): Promise<{ foreshadow: Foreshadow }>;
  addEvent(
    workId: string,
    foreshadowId: string,
    input: z.input<typeof foreshadowEventCreateRequestSchema>
  ): Promise<{ foreshadow: Foreshadow; event: ForeshadowEvent }>;
  listEvents(workId: string, foreshadowId: string): Promise<{ events: ForeshadowEvent[] }>;
  remove(workId: string, foreshadowId: string): Promise<{ deleted: boolean }>;
}

function root(workId: string): string {
  return `/api/v1/works/${part(workId)}/foreshadows`;
}

export const foreshadowClient: ForeshadowClient = {
  list(workId, query) {
    const parsed = query ? foreshadowListQuerySchema.parse(query) : undefined;
    const params = new URLSearchParams();
    if (parsed?.status) params.set('status', parsed.status);
    if (parsed?.chapterId) params.set('chapterId', parsed.chapterId);
    if (parsed?.overdue) params.set('overdue', parsed.overdue);
    if (parsed?.q) params.set('q', parsed.q);
    const qs = params.toString();
    return apiRequest(`${root(workId)}${qs ? `?${qs}` : ''}`, listResultSchema);
  },
  create(workId, input) {
    return apiRequest(root(workId), mutationResultSchema, json('POST', foreshadowCreateRequestSchema.parse(input)));
  },
  patch(workId, foreshadowId, patch) {
    return apiRequest(
      `${root(workId)}/${part(foreshadowId)}`,
      foreshadowResultSchema,
      json('PATCH', foreshadowPatchRequestSchema.parse(patch))
    );
  },
  addEvent(workId, foreshadowId, input) {
    return apiRequest(
      `${root(workId)}/${part(foreshadowId)}/events`,
      mutationResultSchema,
      json('POST', foreshadowEventCreateRequestSchema.parse(input))
    );
  },
  listEvents(workId, foreshadowId) {
    return apiRequest(`${root(workId)}/${part(foreshadowId)}/events`, eventsResultSchema);
  },
  remove(workId, foreshadowId) {
    return apiRequest(`${root(workId)}/${part(foreshadowId)}`, deletedResultSchema, { method: 'DELETE' });
  }
};
