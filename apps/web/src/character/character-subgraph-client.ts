// ============================================================================
// M3c-7 · 子图预览前端客户端（数据访问层）
// 依据：packages/contracts/src/subgraph.ts（请求 / 结果 / meta 唯一真源）
//       apps/api/src/character/subgraph/subgraph.controller.ts（POST .../subgraph/preview）
//
// 职责：
//   - previewSubgraph：POST /api/v1/works/:workId/subgraph/preview
//     请求先过 subgraphRequestSchema（补齐默认值、去空白/去重、拦截 >3 阵营），
//     响应按 subgraphPreviewResponseSchema 校验后返回。
// 错误：统一抛 ApiError{status, code, message, details, requestId}。
// ============================================================================

import {
  subgraphPreviewResponseSchema,
  subgraphRequestSchema,
  type SubgraphPreviewResponse,
  type SubgraphRequestInput
} from '@storyforge/contracts';
import { apiRequest } from '../api/client';

/** 子图预览客户端（测试可注入同形状实现） */
export interface CharacterSubgraphClient {
  preview: (workId: string, request: SubgraphRequestInput) => Promise<SubgraphPreviewResponse>;
}

/**
 * 构建并返回当前作品的子图预览。
 * faction_names 非空即由后端走策略 D（阵营切片）；为空数组时 A/B/C/E 行为与改造前一致。
 */
export function previewSubgraph(
  workId: string,
  request: SubgraphRequestInput
): Promise<SubgraphPreviewResponse> {
  return apiRequest(
    `/api/v1/works/${encodeURIComponent(workId)}/subgraph/preview`,
    subgraphPreviewResponseSchema,
    { method: 'POST', body: JSON.stringify(subgraphRequestSchema.parse(request)) }
  );
}

/** 模块级默认实现（面板默认注入，测试传 mock） */
export const characterSubgraphClient: CharacterSubgraphClient = { preview: previewSubgraph };
