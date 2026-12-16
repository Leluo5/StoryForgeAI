import { z } from 'zod';
import { apiRequest } from '../api/client';

// W17 T08 节点起草（剧情强化设计 §5.2）：
// 后端切片由后端工程师承接，共享契约尚未进入 @storyforge/contracts；
// 前端先按设计约定的 { taskId } 响应落地，后端契约发布后替换为共享 schema。
// 端点：POST /works/:workId/plot-tree/nodes/:nodeId/draft

const part = encodeURIComponent;
const root = (workId: string): string => `/api/v1/works/${part(workId)}/plot-tree`;

// 响应形状：设计稿写 `taskId`，仓库既有接口统一 snake_case；后端契约定稿前两者都接受。
const nodeDraftResultSchema = z.union([
  z.object({ task_id: z.string().uuid() }).transform((value) => ({ taskId: value.task_id })),
  z.object({ taskId: z.string().uuid() })
]);

export interface NodeDraftClient {
  createNodeDraft(workId: string, nodeId: string): Promise<{ taskId: string }>;
}

export const nodeDraftClient: NodeDraftClient = {
  createNodeDraft(workId, nodeId) {
    return apiRequest(
      `${root(workId)}/nodes/${part(nodeId)}/draft`,
      nodeDraftResultSchema,
      { method: 'POST' }
    );
  }
};
