import { z } from 'zod';
import {
  plotFactCheckupResponseSchema,
  plotFactCreateRequestSchema,
  plotFactEventCreateRequestSchema,
  plotFactEventSchema,
  plotFactListQuerySchema,
  plotFactMatrixListSchema,
  plotFactOverviewListSchema,
  plotFactPatchRequestSchema,
  plotFactSchema,
  type PlotFact,
  type PlotFactCheckupResponse,
  type PlotFactEvent,
  type PlotFactListQuery,
  type PlotFactMatrix,
  type PlotFactOverview
} from '@storyforge/contracts';
import { apiRequest } from '../api/client';

// M3c-6 T08 读者信息差前端 API 封装（设计 §5.2 接口表，12 端点）。
// 复用 apiRequest（CSRF、错误包络、Zod 输出校验）；读多写少，写操作只落 plot_facts / plot_fact_events，
// 绝不调用 writer/saveChange（完成标准：不触发章节版本，I-01）。

const part = encodeURIComponent;
const json = (method: string, body: unknown): RequestInit => ({ method, body: JSON.stringify(body) });

const factsResultSchema = z.object({ facts: z.array(plotFactSchema) });
const factResultSchema = z.object({ fact: plotFactSchema });
const archivedResultSchema = z.object({ archived: z.boolean() });
const eventsResultSchema = z.object({ events: z.array(plotFactEventSchema) });
const eventResultSchema = z.object({ event: plotFactEventSchema });
const deletedResultSchema = z.object({ deleted: z.boolean() });
const matrixResultSchema = z.object({ matrix: plotFactMatrixListSchema });
const overviewResultSchema = z.object({ overview: plotFactOverviewListSchema });

export interface PlotFactsClient {
  /** 事实列表（GET /works/:workId/plot-facts），支持 status / q（设计 §7.1） */
  listFacts(workId: string, query?: PlotFactListQuery): Promise<{ facts: PlotFact[] }>;
  /** 事实详情（GET .../plot-facts/:factId） */
  getFact(workId: string, factId: string): Promise<{ fact: PlotFact }>;
  /** 新建事实（POST .../plot-facts），超过 50 条返回 409 PLOT_FACT_LIMIT */
  createFact(workId: string, input: z.input<typeof plotFactCreateRequestSchema>): Promise<{ fact: PlotFact }>;
  /** 修改事实（PATCH .../plot-facts/:factId） */
  patchFact(
    workId: string,
    factId: string,
    patch: z.input<typeof plotFactPatchRequestSchema>
  ): Promise<{ fact: PlotFact }>;
  /** 归档事实（DELETE .../plot-facts/:factId），不物理删除（I-09） */
  archiveFact(workId: string, factId: string): Promise<{ archived: boolean }>;
  /** 事件列表（GET .../plot-facts/:factId/events），按创建时间升序 */
  listEvents(workId: string, factId: string): Promise<{ events: PlotFactEvent[] }>;
  /** 本章事件（GET .../plot-facts/events?chapter_id=），编辑器侧栏用（设计 §7.3） */
  listChapterEvents(workId: string, chapterId: string): Promise<{ events: PlotFactEvent[] }>;
  /** 追加事件（POST .../plot-facts/:factId/events） */
  addEvent(
    workId: string,
    factId: string,
    input: z.input<typeof plotFactEventCreateRequestSchema>
  ): Promise<{ event: PlotFactEvent }>;
  /** 删除事件（DELETE .../:eventId），服务端重新推导状态（I-06） */
  removeEvent(workId: string, factId: string, eventId: string): Promise<{ deleted: boolean }>;
  /** 截至某章的知情矩阵（GET .../plot-facts/matrix?chapter_id=） */
  getMatrix(workId: string, chapterId: string): Promise<{ matrix: PlotFactMatrix[] }>;
  /** 信息差体检（GET .../plot-facts/checkup），F-01–F-05 */
  checkup(workId: string, factId?: string): Promise<PlotFactCheckupResponse>;
  /** 地图数据（GET .../plot-facts/overview）：读者获知章、知情角色、问题标记 */
  overview(workId: string): Promise<{ overview: PlotFactOverview[] }>;
}

function factsRoot(workId: string): string {
  return `/api/v1/works/${part(workId)}/plot-facts`;
}

export const plotFactsClient: PlotFactsClient = {
  listFacts(workId, query) {
    const parsed = query ? plotFactListQuerySchema.parse(query) : undefined;
    const params = new URLSearchParams();
    if (parsed?.status) params.set('status', parsed.status);
    if (parsed?.q) params.set('q', parsed.q);
    const qs = params.toString();
    return apiRequest(`${factsRoot(workId)}${qs ? `?${qs}` : ''}`, factsResultSchema);
  },
  getFact(workId, factId) {
    return apiRequest(`${factsRoot(workId)}/${part(factId)}`, factResultSchema);
  },
  createFact(workId, input) {
    return apiRequest(
      factsRoot(workId),
      factResultSchema,
      json('POST', plotFactCreateRequestSchema.parse(input))
    );
  },
  patchFact(workId, factId, patch) {
    return apiRequest(
      `${factsRoot(workId)}/${part(factId)}`,
      factResultSchema,
      json('PATCH', plotFactPatchRequestSchema.parse(patch))
    );
  },
  archiveFact(workId, factId) {
    return apiRequest(`${factsRoot(workId)}/${part(factId)}`, archivedResultSchema, { method: 'DELETE' });
  },
  listEvents(workId, factId) {
    return apiRequest(`${factsRoot(workId)}/${part(factId)}/events`, eventsResultSchema);
  },
  listChapterEvents(workId, chapterId) {
    const qs = new URLSearchParams({ chapter_id: chapterId }).toString();
    return apiRequest(`${factsRoot(workId)}/events?${qs}`, eventsResultSchema);
  },
  addEvent(workId, factId, input) {
    return apiRequest(
      `${factsRoot(workId)}/${part(factId)}/events`,
      eventResultSchema,
      json('POST', plotFactEventCreateRequestSchema.parse(input))
    );
  },
  removeEvent(workId, factId, eventId) {
    return apiRequest(`${factsRoot(workId)}/${part(factId)}/events/${part(eventId)}`, deletedResultSchema, {
      method: 'DELETE'
    });
  },
  getMatrix(workId, chapterId) {
    const qs = new URLSearchParams({ chapter_id: chapterId }).toString();
    return apiRequest(`${factsRoot(workId)}/matrix?${qs}`, matrixResultSchema);
  },
  checkup(workId, factId) {
    const qs = factId ? `?${new URLSearchParams({ fact_id: factId }).toString()}` : '';
    return apiRequest(`${factsRoot(workId)}/checkup${qs}`, plotFactCheckupResponseSchema);
  },
  overview(workId) {
    return apiRequest(`${factsRoot(workId)}/overview`, overviewResultSchema);
  }
};
