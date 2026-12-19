import { z } from 'zod';
import {
  consistencyCheckRequestSchema,
  consistencyCheckResponseSchema,
  consistencyFindingPatchRequestSchema,
  consistencyFindingSchema,
  consistencyIgnoreDeleteResponseSchema,
  consistencyIgnoreListResponseSchema,
  consistencyIgnorePutRequestSchema,
  consistencyIgnoreResponseSchema,
  consistencyIgnoreStatSchema,
  consistencyRunSchema,
  type ConsistencyCheckRequest,
  type ConsistencyCheckResponse,
  type ConsistencyFinding,
  type ConsistencyIgnore,
  type ConsistencyIgnoreStat,
  type ConsistencyRun
} from '@storyforge/contracts';
import { apiRequest } from '../api/client';

// W25a F3 §2.10 一致性检查前端 API 封装：入口两处共用同一页面，不设开关。
// W1–W4 缺口 #3：忽略状态三端点（GET/PUT/DELETE .../ignores），服务端由
// PLOT_CONSISTENCY_IGNORES 门禁（默认关，关闭态 404）。

const part = encodeURIComponent;
const json = (method: string, body: unknown): RequestInit => ({ method, body: JSON.stringify(body) });

const runsResultSchema = z.object({ runs: z.array(consistencyRunSchema) });
const findingsResultSchema = z.object({ findings: z.array(consistencyFindingSchema) });
const findingResultSchema = z.object({ finding: consistencyFindingSchema });
const statsResultSchema = z.object({ stats: z.array(consistencyIgnoreStatSchema) });

export interface ConsistencyClient {
  check(workId: string, input?: ConsistencyCheckRequest): Promise<ConsistencyCheckResponse>;
  listRuns(workId: string, limit?: number): Promise<{ runs: ConsistencyRun[] }>;
  listFindings(
    workId: string,
    runId: string,
    status?: 'open' | 'ignored' | 'fixed'
  ): Promise<{ findings: ConsistencyFinding[] }>;
  patchFinding(
    workId: string,
    findingId: string,
    patch: z.input<typeof consistencyFindingPatchRequestSchema>
  ): Promise<{ finding: ConsistencyFinding }>;
  ignoreStats(workId: string): Promise<{ stats: ConsistencyIgnoreStat[] }>;
  /** #3 作品级忽略状态（含 resolved，供「已忽略」折叠与解除） */
  listIgnores(workId: string): Promise<{ ignores: ConsistencyIgnore[] }>;
  /** #3 按稳定指纹幂等写入（置 ignored 必须带原因） */
  putIgnore(
    workId: string,
    input: z.input<typeof consistencyIgnorePutRequestSchema>
  ): Promise<{ ignore: ConsistencyIgnore }>;
  /** #3 解除忽略（删除状态记录，计数保留） */
  deleteIgnore(workId: string, fingerprint: string): Promise<{ fingerprint: string; removed: boolean }>;
}

function root(workId: string): string {
  return `/api/v1/works/${part(workId)}/consistency`;
}

export const consistencyClient: ConsistencyClient = {
  check(workId, input) {
    return apiRequest(
      `${root(workId)}/check`,
      consistencyCheckResponseSchema,
      json('POST', consistencyCheckRequestSchema.parse(input ?? {}))
    );
  },
  listRuns(workId, limit = 20) {
    const qs = new URLSearchParams({ limit: String(limit) }).toString();
    return apiRequest(`${root(workId)}/runs?${qs}`, runsResultSchema);
  },
  listFindings(workId, runId, status) {
    const qs = status ? `?${new URLSearchParams({ status }).toString()}` : '';
    return apiRequest(`${root(workId)}/runs/${part(runId)}/findings${qs}`, findingsResultSchema);
  },
  patchFinding(workId, findingId, patch) {
    return apiRequest(
      `${root(workId)}/findings/${part(findingId)}`,
      findingResultSchema,
      json('PATCH', consistencyFindingPatchRequestSchema.parse(patch))
    );
  },
  ignoreStats(workId) {
    return apiRequest(`${root(workId)}/ignore-stats`, statsResultSchema);
  },
  listIgnores(workId) {
    return apiRequest(`${root(workId)}/ignores`, consistencyIgnoreListResponseSchema);
  },
  putIgnore(workId, input) {
    return apiRequest(
      `${root(workId)}/ignores`,
      consistencyIgnoreResponseSchema,
      json('PUT', consistencyIgnorePutRequestSchema.parse(input))
    );
  },
  deleteIgnore(workId, fingerprint) {
    return apiRequest(
      `${root(workId)}/ignores/${part(fingerprint)}`,
      consistencyIgnoreDeleteResponseSchema,
      { method: 'DELETE' }
    );
  }
};
