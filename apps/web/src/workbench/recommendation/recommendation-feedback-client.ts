// W20 T03 前端 · 推荐负反馈客户端（三档系数与冷却由服务端决定，前端只提交原因）

import { z } from 'zod';
import {
  recommendFeedbackResponseSchema,
  type RecommendFeedbackReason,
  type RecommendFeedbackResponse
} from '@storyforge/contracts';
import { apiRequest } from '../../api/client';

const resetResponseSchema = z.object({ removed: z.number().int().nonnegative() }).strict();

const root = '/api/v1/works';

function jsonInit(body: unknown): RequestInit {
  return {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body)
  };
}

export function submitRecommendFeedback(
  workId: string,
  entryId: string,
  reason: RecommendFeedbackReason
): Promise<RecommendFeedbackResponse> {
  return apiRequest(
    `${root}/${workId}/recommendations/${entryId}/feedback`,
    recommendFeedbackResponseSchema,
    jsonInit({ reason })
  );
}

export function revokeRecommendFeedback(
  workId: string,
  entryId: string
): Promise<RecommendFeedbackResponse> {
  return apiRequest(
    `${root}/${workId}/recommendations/${entryId}/feedback`,
    recommendFeedbackResponseSchema,
    { method: 'DELETE' }
  );
}

/** 恢复默认偏好：清空本作品全部负反馈 */
export function resetRecommendFeedback(workId: string): Promise<{ removed: number }> {
  return apiRequest(
    `${root}/${workId}/recommendations/feedback/reset`,
    resetResponseSchema,
    { method: 'POST' }
  );
}
