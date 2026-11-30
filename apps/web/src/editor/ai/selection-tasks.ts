import {
  acceptCandidateRequestSchema,
  acceptCandidateResponseSchema,
  candidateSchema,
  selectionRewriteRequestSchema,
  selectionRewriteResponseSchema,
  selectionRewriteToneSchema,
  type Candidate,
  type SelectionRewriteMode
} from '@storyforge/contracts';
import { z } from 'zod';
import { apiRequest } from '../../api/client';

/** 接受响应（契约未导出具名类型，由 schema 推导） */
export type AcceptCandidateResponse = z.infer<typeof acceptCandidateResponseSchema>;
/** 语气：契约只导出了 schema，未导出具名类型 */
export type SelectionRewriteTone = z.infer<typeof selectionRewriteToneSchema>;
export type { SelectionRewriteMode };

// ───────────────────────────── 选区 AI 接口客户端（T24） ─────────────────────────────
// 选区任务的根路径与 M3a 的 /works 不同：全部挂在 /api/v1/editor 下，
// 且不含作品/章节路径段（归属由服务端按 task_id 反查）。

const root = '/api/v1/editor';
const part = encodeURIComponent;
const json = (method: string, body: unknown): RequestInit => ({ method, body: JSON.stringify(body) });

/** 任务快照（含已产候选）；断线后的兜底补取路径 */
export interface SelectionTaskSnapshot {
  task_id: string;
  status: string;
  chapter_id: string | null;
  base_version: number;
  result_revision_set_id: string | null;
  candidates: Candidate[];
}

/** 发起选区 AI 任务的入参（客户端只需给业务参数，`client_request_id` 由调用方生成） */
export type SelectionTaskRequest = z.input<typeof selectionRewriteRequestSchema>;

const snapshotResponseSchema = z.object({
  task_id: z.string().uuid(),
  status: z.string(),
  chapter_id: z.string().nullable(),
  base_version: z.number().int().nonnegative(),
  result_revision_set_id: z.string().uuid().nullable(),
  candidates: z.array(candidateSchema)
});

const cancelResponseSchema = z.object({
  task_id: z.string().uuid(),
  status: z.string()
});

/** 发起选区 AI 任务：新建 201、同 `client_request_id` 幂等命中 200 */
export function createSelectionTask(input: SelectionTaskRequest): Promise<{ task_id: string }> {
  return apiRequest(
    `${root}/selection-tasks`,
    selectionRewriteResponseSchema,
    json('POST', selectionRewriteRequestSchema.parse(input))
  );
}

/** 任务快照；重连/切回页面时用来补齐事件流可能丢失的候选 */
export function getSelectionTask(taskId: string): Promise<SelectionTaskSnapshot> {
  return apiRequest(`${root}/selection-tasks/${part(taskId)}`, snapshotResponseSchema);
}

/** 接受候选：物化修订集并推进章节版本；返回权威 `chapter_version`（不采信 SSE 事件） */
export function acceptSelectionCandidate(
  taskId: string,
  candidateId: string,
  baseVersion: number,
  idempotencyKey?: string
): Promise<AcceptCandidateResponse> {
  return apiRequest(
    `${root}/selection-tasks/${part(taskId)}/candidates/${part(candidateId)}/accept`,
    acceptCandidateResponseSchema,
    json(
      'POST',
      acceptCandidateRequestSchema.parse({
        base_version: baseVersion,
        ...(idempotencyKey ? { idempotency_key: idempotencyKey } : {})
      })
    )
  );
}

/** 拒绝候选：零写入，恒 204 */
export async function rejectSelectionCandidate(taskId: string, candidateId: string): Promise<void> {
  await apiRequestRaw(`${root}/selection-tasks/${part(taskId)}/candidates/${part(candidateId)}/reject`);
}

/** 取消任务：202，任务置 cancelled（已产候选保留但不可再接受） */
export async function cancelSelectionTask(taskId: string): Promise<{ task_id: string; status: string }> {
  return apiRequest(
    `${root}/selection-tasks/${part(taskId)}/cancel`,
    cancelResponseSchema,
    json('POST', {})
  );
}

// ───────────────────────────── 内部：204 原语 ─────────────────────────────

// 204 无响应体，apiRequest 的 JSON 解包会失败，故单独发请求。
// CSRF 与 apiRequest 保持一致：写操作必须带 x-csrf-token。
function csrfToken(): string {
  const cookie = document.cookie.split('; ').find((item) => item.startsWith('storyforge_csrf='));
  return decodeURIComponent(cookie?.slice('storyforge_csrf='.length) ?? '');
}

async function apiRequestRaw(path: string): Promise<void> {
  const response = await fetch(path, {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json', 'x-csrf-token': csrfToken() },
    body: JSON.stringify({})
  });
  if (!response.ok) throw new Error(`Request failed (${response.status})`);
}