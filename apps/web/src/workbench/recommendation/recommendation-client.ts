// ============================================================================
// M-Rec-1 T05 · 推荐 API 前端客户端（数据访问层）
// 依据：docs/01-产品与设计/工作台智能推荐M-Rec-1详细设计.md §三 接口
//       apps/api/src/knowledge/recommendation/recommendation.controller.ts
//
// 职责：
//   - fetchRecommend：POST /api/v1/works/:workId/recommend
//   - reportEvents：POST /api/v1/works/:workId/recommend/events
//     统一走 apiRequest（自带 CSRF、credentials include、schema.parse）。
//
// 错误：统一抛 ApiError{status, code, message, details, requestId}。
// 依赖：仅 ../api/client 与 @storyforge/contracts schema。
// ============================================================================

import { apiRequest } from '../../api/client';
import {
  recommendContextSchema,
  recommendEventsRequestSchema,
  recommendEventsResponseSchema,
  recommendResponseSchema
} from '@storyforge/contracts';
import type {
  RecommendContextInput,
  RecommendEventsRequest,
  RecommendEventsResponse,
  RecommendResponse
} from '@storyforge/contracts';

/**
 * 获取推荐候选列表。
 * POST /api/v1/works/:workId/recommend
 * @returns 契约 RecommendResponse（items ≤8，empty_reason 分流）
 */
export function fetchRecommend(
  workId: string,
  context: RecommendContextInput
): Promise<RecommendResponse> {
  return apiRequest(
    `/api/v1/works/${encodeURIComponent(workId)}/recommend`,
    recommendResponseSchema,
    { method: 'POST', body: JSON.stringify(recommendContextSchema.parse(context)) }
  );
}

/**
 * 批量上报行为事件（可丢，D10）。
 * POST /api/v1/works/:workId/recommend/events
 * @returns { recorded, rejected, degraded }；存储不可用仍 200（fail-open）
 */
export function reportEvents(
  workId: string,
  events: RecommendEventsRequest['events']
): Promise<RecommendEventsResponse> {
  return apiRequest(
    `/api/v1/works/${encodeURIComponent(workId)}/recommend/events`,
    recommendEventsResponseSchema,
    { method: 'POST', body: JSON.stringify(recommendEventsRequestSchema.parse({ events })) }
  );
}
