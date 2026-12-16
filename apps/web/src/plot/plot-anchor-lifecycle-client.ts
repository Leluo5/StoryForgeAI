import { z } from 'zod';
import {
  batchPlotAnchorRequestSchema,
  batchPlotAnchorResponseSchema,
  plotAnchorEventSchema,
  plotAnchorLifecycleItemSchema,
  rebindPlotAnchorRequestSchema,
  type BatchPlotAnchorRequest,
  type BatchPlotAnchorResponse,
  type PlotAnchorEvent,
  type PlotAnchorLifecycleItem,
  type PlotAnchorLifecycleQuery,
  type RebindPlotAnchorRequest
} from '@storyforge/contracts';
import { apiRequest } from '../api/client';

// W25b F4 §2.11 锚点后半程前端 API 封装（列表 / 重挂 / 解除 / 批量）。
// 开关 plot.anchorLifecycle 默认关：后端 404，调用方需先判开关。

const part = encodeURIComponent;
const json = (method: string, body: unknown): RequestInit => ({ method, body: JSON.stringify(body) });

const listResultSchema = z.object({ anchors: z.array(plotAnchorLifecycleItemSchema) });
const mutationResultSchema = z.object({ anchor: plotAnchorLifecycleItemSchema, event: plotAnchorEventSchema });

export interface PlotAnchorLifecycleClient {
  /** 失效/生效锚点列表（GET /works/:workId/plot-anchors） */
  list(workId: string, query?: PlotAnchorLifecycleQuery): Promise<{ anchors: PlotAnchorLifecycleItem[] }>;
  /** 重挂到同章新段落（跨章 409） */
  rebind(
    workId: string,
    anchorId: string,
    input: z.input<typeof rebindPlotAnchorRequestSchema>
  ): Promise<{ anchor: PlotAnchorLifecycleItem; event: PlotAnchorEvent }>;
  /** 解除关联：保留锚点行与事件 */
  detach(workId: string, anchorId: string): Promise<{ anchor: PlotAnchorLifecycleItem; event: PlotAnchorEvent }>;
  /** 批量重挂/解除（≤100） */
  batch(workId: string, input: z.input<typeof batchPlotAnchorRequestSchema>): Promise<BatchPlotAnchorResponse>;
}

export const plotAnchorLifecycleClient: PlotAnchorLifecycleClient = {
  list(workId, query = {}) {
    const search = new URLSearchParams();
    if (query.status) search.set('status', query.status);
    if (query.chapterId) search.set('chapterId', query.chapterId);
    const suffix = search.size > 0 ? `?${search.toString()}` : '';
    return apiRequest(`/api/v1/works/${part(workId)}/plot-anchors${suffix}`, listResultSchema);
  },
  rebind(workId, anchorId, input) {
    return apiRequest(
      `/api/v1/works/${part(workId)}/plot-anchors/${part(anchorId)}/rebind`,
      mutationResultSchema,
      json('POST', rebindPlotAnchorRequestSchema.parse(input))
    );
  },
  detach(workId, anchorId) {
    return apiRequest(
      `/api/v1/works/${part(workId)}/plot-anchors/${part(anchorId)}/detach`,
      mutationResultSchema,
      json('POST', {})
    );
  },
  batch(workId, input) {
    return apiRequest(
      `/api/v1/works/${part(workId)}/plot-anchors/batch-rebind`,
      batchPlotAnchorResponseSchema,
      json('POST', batchPlotAnchorRequestSchema.parse(input))
    );
  }
};

export type { BatchPlotAnchorRequest, PlotAnchorLifecycleItem, RebindPlotAnchorRequest };
