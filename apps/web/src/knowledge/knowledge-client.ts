// ============================================================================
// M3c-3 知识库 · 前端客户端（L4 数据访问层）
// 依据：docs/04-功能交付档案/M3c-3-知识库/02-技术方案.md §6.1~§6.8
//
// 职责：封装后端全部 34 个 knowledge 端点，统一走 apiRequest（JSON），
//       二进制下载 / multipart 上传走同源 fetchRaw（唯一允许的 fetch）。
//       作品引用走 /api/v1/works/:workId/knowledge 前缀，其余走 /api/v1/knowledge。
//
// 错误：统一抛 ApiError{status, code, message, details, requestId}，409 的
//       details.current_version 由 knowledgeErrorMessage 优先读取。
//
// 注意：本文件保留 T36 前的旧一代函数导出（createEntryPreview/commitEntry/
//       searchEntries/getEntry/updateEntry/deleteEntry/linkEntry/extractOutline/
//       exportMarkdown/importPreview/importMarkdown/validateMarkdown）作为兼容
//       别名，供 knowledge-panel.tsx / knowledge-page.tsx 及其测试使用。
//       【T36 旧代码处置将移除这些别名】
// ============================================================================

import { z } from 'zod';
import { apiRequest, ApiError } from '../api/client';
import {
  knowledgeEntryDetailSchema,
  knowledgeEntrySummarySchema,
  knowledgeSearchResponseSchema,
  knowledgeEntryCreateRequestSchema,
  knowledgeEntryPatchRequestSchema,
  knowledgeSearchQuerySchema,
  knowledgeTagSchema,
  knowledgeTagRequestSchema,
  knowledgeTagListQuerySchema,
  knowledgeTagRenameRequestSchema,
  knowledgeLinkSchema,
  knowledgeLinkCreateRequestSchema,
  knowledgeRefCreateRequestSchema,
  knowledgeRefCopyRequestSchema,
  knowledgeJobSchema,
  knowledgeJobStatusSchema,
  knowledgeUploadResponseSchema,
  knowledgeImportPreviewResponseSchema,
  knowledgeImportCommitRequestSchema,
  knowledgeRestorePreviewResponseSchema,
  knowledgeRestoreCommitRequestSchema,
  knowledgeExportRequestSchema,
  knowledgeBackupCreateRequestSchema,
  knowledgeSummaryQuerySchema,
  knowledgeRestructureRequestSchema,
  knowledgeJobListQuerySchema,
  knowledgeFlagsRequestSchema,
  knowledgeEntryPurgeRequestSchema,
  knowledgeJobEventSchema,
  knowledgeJobEventTypeSchema,
  knowledgeJobProgressSchema,
  knowledgeErrorCode,
  knowledgeDetectTypeRequestSchema,
  knowledgeDetectTypeResponseSchema,
  knowledgeBatchExportRequestSchema,
  knowledgeBatchExportResponseSchema,
  knowledgeBatchDeleteRequestSchema,
  knowledgeBatchDeleteResponseSchema,
  knowledgeBatchFlagsRequestSchema,
  knowledgeBatchFlagsResponseSchema,
  knowledgeEntrySchema,
  knowledgeEntryListItemSchema,
  createKnowledgeEntryRequestSchema,
  commitKnowledgeEntryRequestSchema,
  updateKnowledgeEntryRequestSchema,
  linkKnowledgeRequestSchema,
  extractOutlineRequestSchema,
  searchKnowledgeRequestSchema,
  searchKnowledgeResponseSchema,
  exportKnowledgeMarkdownRequestSchema,
  exportKnowledgeMarkdownResponseSchema,
  importKnowledgePreviewRequestSchema,
  importKnowledgePreviewResponseSchema,
  importKnowledgeRequestSchema,
  importKnowledgeResultSchema,
  validateKnowledgeMarkdownRequestSchema,
  validateKnowledgeMarkdownResponseSchema,
  knowledgeEntryTypeInputSchema,
  knowledgeConflictStrategySchema,
  // M3c-5 T08：标签治理（搜索 / 更新 / 合并）与条目建议（建议 / 列表 / 采纳）
  knowledgeTagSearchQuerySchema,
  knowledgeTagSearchResponseSchema,
  knowledgeTagSearchItemSchema,
  updateTagBodySchema,
  knowledgeTagMergeRequestSchema,
  mergeTagResponseSchema,
  knowledgeTagSuggestRequestSchema,
  knowledgeTagSuggestResponseSchema,
  knowledgeTagSuggestionListQuerySchema,
  knowledgeTagSuggestionSchema,
  knowledgeTagSuggestionDecideRequestSchema,
  knowledgeTagSuggestionDecideResponseSchema,
  // M3c-5 T10：生成前知识注入（解析注入包，供生成前确认条展示）
  knowledgeInjectionQuerySchema,
  knowledgeInjectionSchema,
  // M3c-5 T13：引用展示（删除前引用预检）
  knowledgeReferencesPreviewSchema,
  // 接口契约 §5.7.2 / §5.7.5：库务 Job 创建与 apply / dismiss（步 4 前端）
  knowledgeAgentJobCreateRequestSchema,
  knowledgeAgentJobCreateResponseSchema,
  knowledgeJobApplyRequestSchema,
  knowledgeJobConsumeResponseSchema,
  // RA-4 T05 流程 A：小说快照角色提升为档案（预览 / 提交同一端点）
  promoteNovelCharacterRequestSchema,
  promoteNovelCharacterPreviewSchema,
  promoteNovelCharacterResultSchema,
  // D-4 标签携带：响应 tags / tag_refs 一致性校验用的单次上限
  KNOWLEDGE_TAG_COUNT_MAX,
  // D-6 作者级「信任自动标」设置（GET/PUT /knowledge/settings）
  knowledgeSettingsSchema,
  updateKnowledgeSettingsRequestSchema
} from '@storyforge/contracts';
import type {
  KnowledgeEntrySummary,
  KnowledgeEntryDetail,
  KnowledgeSearchQuery,
  KnowledgeSearchResponse,
  KnowledgeEntryCreateRequest,
  KnowledgeEntryPatchRequest,
  KnowledgeTag,
  KnowledgeTagRequest,
  KnowledgeTagListQuery,
  KnowledgeTagRenameRequest,
  KnowledgeLink,
  KnowledgeLinkCreateRequest,
  KnowledgeRefCreateRequest,
  KnowledgeRefCopyRequest,
  KnowledgeJob,
  KnowledgeJobListQuery,
  KnowledgeJobEvent,
  KnowledgeJobKind,
  KnowledgeJobStatus,
  KnowledgeUploadResponse,
  KnowledgeImportPreviewResponse,
  KnowledgeImportCommitRequest,
  KnowledgeRestorePreviewResponse,
  KnowledgeRestoreCommitRequest,
  KnowledgeExportRequest,
  KnowledgeBackupCreateRequest,
  KnowledgeFlagsRequest,
  KnowledgeSummaryQuery,
  KnowledgeRestructureRequest,
  KnowledgeScope,
  KnowledgeEntryType,
  KnowledgeType,
  KnowledgeEntry,
  KnowledgeEntryListItem,
  KnowledgeDetectTypeRequest,
  KnowledgeDetectTypeResponse,
  KnowledgeBatchExportRequest,
  KnowledgeBatchExportResponse,
  KnowledgeBatchDeleteRequest,
  KnowledgeBatchDeleteResponse,
  KnowledgeBatchFlagsRequest,
  KnowledgeBatchFlagsResponse,
  CreateKnowledgeEntryRequest,
  CommitKnowledgeEntryRequest,
  UpdateKnowledgeEntryRequest,
  LinkKnowledgeRequest,
  ExtractOutlineRequest,
  SearchKnowledgeRequest,
  SearchKnowledgeResponse,
  ExportKnowledgeMarkdownRequest,
  ExportKnowledgeMarkdownResponse,
  ImportKnowledgePreviewRequest,
  ImportKnowledgePreviewResponse,
  ImportKnowledgeRequest,
  ImportKnowledgeResult,
  ValidateKnowledgeMarkdownRequest,
  ValidateKnowledgeMarkdownResponse,
  KnowledgeTagSearchQuery,
  KnowledgeTagSearchResponse,
  KnowledgeTagSearchItem,
  UpdateTagBody,
  KnowledgeTagMergeRequest,
  MergeTagResponse,
  KnowledgeTagSuggestRequest,
  KnowledgeTagSuggestResponse,
  KnowledgeTagSuggestion,
  KnowledgeTagSuggestionListQuery,
  KnowledgeTagSuggestionDecideRequest,
  KnowledgeTagSuggestionDecideResponse,
  KnowledgeInjection,
  KnowledgeReferencesPreview,
  KnowledgeAgentJobCreateRequest,
  KnowledgeAgentJobCreateResponse,
  KnowledgeJobApplyRequest,
  KnowledgeJobConsumeResponse,
  PromoteNovelCharacterInput,
  PromoteNovelCharacterPreview,
  PromoteNovelCharacterResult,
  KnowledgeTagRef,
  KnowledgeSettings,
  UpdateKnowledgeSettingsRequest
} from '@storyforge/contracts';

// 列表查询入参（允许省略带默认值的 time_field/limit，由 schema.parse 补默认）
export type KnowledgeSearchQueryInput = z.input<typeof knowledgeSearchQuerySchema>;

// ───────────────────── D-4 标签携带响应校验（卷 R2 第二部 §7） ─────────────────────

/** 响应侧标签上限：档案既有标签 ∪ 本次携带的并集，契约放宽到单次输入上限的两倍 */
export const PROMOTION_RESPONSE_TAG_MAX = KNOWLEDGE_TAG_COUNT_MAX * 2;

/**
 * 契约要求响应 `tag_refs` 与 `tags` 同序一一对应（同名片必须靠 `tag_refs` 的
 * slug/scope/work_id 区分双域），不一致时返回可读文案，避免按错位数据渲染标签域。
 */
export function promotionTagRefIssue(
  tags: readonly string[],
  tagRefs: readonly KnowledgeTagRef[]
): string | null {
  if (tagRefs.length !== tags.length) {
    return `服务端返回的标签引用数量不一致（标签 ${tags.length} 个 / 引用 ${tagRefs.length} 个），请刷新后重试。`;
  }
  const index = tagRefs.findIndex((ref, i) => ref.name !== tags[i]);
  if (index >= 0) {
    return `服务端返回的标签引用与标签不同序（第 ${index + 1} 项），请刷新后重试。`;
  }
  return null;
}

// ───────────────────────────── 基础 ─────────────────────────────

const root = '/api/v1/knowledge';
const workRoot = (workId: string): string => `/api/v1/works/${encodeURIComponent(workId)}/knowledge`;
const part = (value: string): string => encodeURIComponent(value);

/** 查询串：parse 后过滤 undefined，数组重复追加 */
function searchParams(query: Record<string, unknown>): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value === undefined || value === null) continue;
    if (Array.isArray(value)) {
      for (const item of value) {
        if (item !== undefined && item !== null) params.append(key, String(item));
      }
    } else {
      params.append(key, String(value));
    }
  }
  const qs = params.toString();
  return qs ? `?${qs}` : '';
}

function json(method: string, body?: unknown, headers?: Record<string, string>): RequestInit {
  const init: RequestInit = { method };
  if (headers !== undefined) init.headers = headers;
  if (body !== undefined) init.body = JSON.stringify(body);
  return init;
}

// ───────────────────────────── 本地响应 schema（后端 service 层形状，非契约） ─────────────────────────────

const referencedBySchema = z.array(
  z
    .object({ work_id: z.string(), work_title: z.string(), ref_count: z.number().int().nonnegative() })
    .strict()
);

/** GET summary：{global, work|null} 计数字段 */
export const knowledgeLibrarySummarySchema = z
  .object({
    global: z.object({ entries: z.number().int().nonnegative(), trash: z.number().int().nonnegative(), references: z.number().int().nonnegative() }).strict(),
    work: z
      .object({ entries: z.number().int().nonnegative(), trash: z.number().int().nonnegative(), references: z.number().int().nonnegative() })
      .strict()
      .nullable()
  })
  .strict();
export type KnowledgeLibrarySummary = z.infer<typeof knowledgeLibrarySummarySchema>;

/** 软删除响应 */
export const knowledgeSoftDeleteResultSchema = z
  .object({ id: z.string(), deleted_at: z.string(), referenced_by: referencedBySchema })
  .strict();
export type KnowledgeSoftDeleteResult = z.infer<typeof knowledgeSoftDeleteResultSchema>;

/** 彻底删除响应（contract 未定义，见 trash.service.ts KnowledgePurgeResult） */
export const knowledgePurgeResultSchema = z
  .object({ id: z.string(), purged_at: z.string(), referenced_by: referencedBySchema })
  .strict();
export type KnowledgePurgeResult = z.infer<typeof knowledgePurgeResultSchema>;

/** 导出（markdown）202 响应 */
export const knowledgeExportResultSchema = z
  .object({ job_id: z.string(), status: knowledgeJobStatusSchema, file_name: z.string(), entry_count: z.number().int().nonnegative() })
  .strict();
export type KnowledgeExportResult = z.infer<typeof knowledgeExportResultSchema>;

/** 导入 commit 202 响应 */
export const knowledgeImportCommitResultSchema = z
  .object({
    job_id: z.string(),
    status: knowledgeJobStatusSchema,
    result: z.object({ created: z.number().int().nonnegative(), skipped: z.number().int().nonnegative(), overwritten: z.number().int().nonnegative() }).strict()
  })
  .strict();
export type KnowledgeImportCommitResult = z.infer<typeof knowledgeImportCommitResultSchema>;

/** 备份创建 202 响应 */
export const knowledgeBackupResultSchema = z
  .object({ job_id: z.string(), status: knowledgeJobStatusSchema, file_name: z.string(), entry_count: z.number().int().nonnegative() })
  .strict();
export type KnowledgeBackupResult = z.infer<typeof knowledgeBackupResultSchema>;

/** 恢复 commit 同步响应 */
export const knowledgeRestoreCommitResultSchema = z
  .object({
    job_id: z.string(),
    status: knowledgeJobStatusSchema,
    result: z.object({ succeeded: z.number().int().nonnegative(), failed: z.number().int().nonnegative(), skipped: z.number().int().nonnegative() }).strict()
  })
  .strict();
export type KnowledgeRestoreCommitResult = z.infer<typeof knowledgeRestoreCommitResultSchema>;

/** 作业列表响应 */
export const knowledgeJobListResponseSchema = z
  .object({ items: z.array(knowledgeJobSchema), total: z.number().int().nonnegative(), next_cursor: z.string().nullable() })
  .strict();
export type KnowledgeJobListResponse = z.infer<typeof knowledgeJobListResponseSchema>;

const okSchema = z.object({ ok: z.literal(true) }).strict();
const entryFlagsSchema = z.object({ favorite: z.boolean(), pinned: z.boolean() }).strict();
const refFlagsSchema = z.object({ id: z.string(), favorite: z.boolean(), pinned: z.boolean() }).strict();
const restructureResultSchema = z.object({ job_id: z.string(), status: knowledgeJobStatusSchema }).strict();

/** 上传输入 */
export interface KnowledgeUploadInput {
  files: File[];
  scope: KnowledgeScope;
  work_id?: string;
  entry_type?: KnowledgeEntryCreateRequest['entry_type'];
  idempotency_key?: string;
}

/** Markdown 导入 preview 选项 */
export interface KnowledgeImportPreviewOptions {
  scope: KnowledgeScope;
  work_id?: string;
  idempotency_key?: string;
}

// ───────────────────────────── 同源 fetch（二进制下载 / multipart 上传） ─────────────────────────────

function csrfToken(): string {
  const cookie = document.cookie.split('; ').find((item) => item.startsWith('storyforge_csrf='));
  return decodeURIComponent(cookie?.slice('storyforge_csrf='.length) ?? '');
}

/** 唯一允许的同源 fetch 封装：仅用于二进制下载与 multipart 上传，JSON 端点一律走 apiRequest */
async function fetchRaw(url: string, init: RequestInit = {}): Promise<Response> {
  const method = (init.method ?? 'GET').toUpperCase();
  const response = await fetch(url, {
    ...init,
    credentials: 'include',
    headers: {
      ...(!['GET', 'HEAD', 'OPTIONS'].includes(method) ? { 'x-csrf-token': csrfToken() } : {}),
      ...init.headers
    }
  });
  if (!response.ok) {
    let code = 'UNKNOWN';
    let message = 'Request failed';
    let details: unknown;
    let requestId = '';
    try {
      const jsonBody = (await response.json()) as {
        request_id?: string;
        error?: { code?: string; message?: string; details?: unknown };
      };
      code = jsonBody.error?.code ?? code;
      message = jsonBody.error?.message ?? message;
      details = jsonBody.error?.details;
      requestId = jsonBody.request_id ?? '';
    } catch {
      // 非 JSON 错误体（如代理 502）：保留默认文案
    }
    throw new ApiError(response.status, code, message, details, requestId);
  }
  return response;
}

// ───────────────────────────── SSE 订阅 ─────────────────────────────

export type KnowledgeStreamState = 'connecting' | 'open' | 'closed';

export interface KnowledgeJobStream {
  close: () => void;
  getState: () => KnowledgeStreamState;
}

export interface KnowledgeJobSubscribeOptions {
  /** 断线重连时先补取历史事件的游标（after_seq），缺省从当前帧起 */
  since?: number;
  onEvent: (event: KnowledgeJobEvent) => void;
  onError?: (cause: Error) => void;
  onStateChange?: (state: KnowledgeStreamState) => void;
}

/** 事件类型全集（§5.7.2：`event:` 行与 data 顶层 `type` 同值） */
const JOB_EVENT_TYPES: readonly KnowledgeJobEvent['type'][] = knowledgeJobEventTypeSchema.options;

/** 终态事件：投递后关闭流，避免 EventSource 自动重连反复回放（§5.7.2「终态事件后关闭流」） */
const TERMINAL_JOB_EVENT_TYPES: readonly KnowledgeJobEvent['type'][] = ['succeeded', 'failed', 'cancelled'];

/** 一帧 SSE 的原始组成：`event:` 行 / `id:` 行 / `data:` 行 */
export interface KnowledgeJobEventFrame {
  /** `event:` 行（具名事件类型）；缺省为 null */
  eventType?: string | null;
  /** `id:` 行 = `job_events.event_seq`，用于 `Last-Event-ID` / `?after_seq=` 断线补取 */
  eventId?: string | null;
  /** `data:` 行（完整事件 JSON） */
  data: string;
}

/**
 * 解析一帧 SSE 为契约事件（`knowledgeJobEventSchema`）。
 * 帧口径（接口契约 §5.7.2 v1.3.9）：
 * `event: <type>` + `id: <event_seq>` + `data: {seq,type,job_id,progress?,payload?,at}`。
 * - `type` 以 data 顶层为准，缺省回退 `event:` 行；未知类型整帧忽略。
 * - `seq` 以 data 顶层为准，缺省回退 `id:` 行。
 * - 进度事件的 `progress` 读顶层（兼容仍放在 `payload.progress` 的帧）。
 * - `payload` / `at` 原样保留；非法 JSON 返回 null（不回调、不打断流）。
 */
export function parseKnowledgeJobEvent(frame: KnowledgeJobEventFrame, jobId: string): KnowledgeJobEvent | null {
  let raw: unknown;
  try {
    raw = JSON.parse(frame.data);
  } catch {
    return null;
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null;
  const data = raw as Record<string, unknown>;

  const type = knowledgeJobEventTypeSchema.safeParse(
    typeof data.type === 'string' && data.type.length > 0 ? data.type : (frame.eventType ?? '')
  );
  if (!type.success) return null;

  const idLine = frame.eventId !== null && frame.eventId !== undefined && frame.eventId !== '' ? Number(frame.eventId) : NaN;
  const seqCandidate = typeof data.seq === 'number' ? data.seq : idLine;
  const seq = Number.isInteger(seqCandidate) && seqCandidate >= 0 ? seqCandidate : 0;

  const payload =
    typeof data.payload === 'object' && data.payload !== null && !Array.isArray(data.payload)
      ? (data.payload as Record<string, unknown>)
      : undefined;
  const progress = knowledgeJobProgressSchema.safeParse(data.progress ?? payload?.progress);

  return {
    seq,
    type: type.data,
    job_id: typeof data.job_id === 'string' && data.job_id.length > 0 ? data.job_id : jobId,
    ...(progress.success ? { progress: progress.data } : {}),
    ...(payload !== undefined ? { payload } : {}),
    at: typeof data.at === 'string' && data.at.length > 0 ? data.at : new Date().toISOString()
  };
}

function subscribeJobEvents(jobId: string, options: KnowledgeJobSubscribeOptions): KnowledgeJobStream {
  const since = Number.isFinite(options.since) ? options.since : undefined;
  const url = `${root}/jobs/${part(jobId)}/events${since !== undefined ? `?after_seq=${since}` : ''}`;
  const source = new EventSource(url, { withCredentials: true });
  let closed = false;
  let state: KnowledgeStreamState = 'connecting';
  /** 已投递帧（`seq:type`）：断线重连服务端按 seq 重放，按帧去重保证不重复推进 */
  const delivered = new Set<string>();

  function setState(next: KnowledgeStreamState): void {
    if (state === next) return;
    if (closed && next !== 'closed') return;
    state = next;
    options.onStateChange?.(next);
  }

  /** 关闭流：主动 close 与终态事件共用，终态后不再自动重连 */
  function shutdown(): void {
    if (closed) return;
    closed = true;
    source.close();
    setState('closed');
  }

  function dispatch(frame: KnowledgeJobEventFrame): void {
    if (closed) return;
    const event = parseKnowledgeJobEvent(frame, jobId);
    if (event === null) return;
    const key = `${event.seq}:${event.type}`;
    if (delivered.has(key)) return;
    delivered.add(key);
    options.onEvent(event);
    if (TERMINAL_JOB_EVENT_TYPES.includes(event.type)) shutdown();
  }

  source.onopen = () => setState('open');
  // 断线：EventSource 自动重连并携带 Last-Event-ID，服务端按 seq 补发；此处只回退连接状态
  source.onerror = () => setState('connecting');
  source.onmessage = (event) =>
    dispatch({ eventType: event.type === 'message' ? null : event.type, eventId: event.lastEventId || null, data: event.data });
  for (const type of JOB_EVENT_TYPES) {
    source.addEventListener(type, (event) => {
      const messageEvent = event as MessageEvent<string>;
      dispatch({ eventType: type, eventId: messageEvent.lastEventId || null, data: messageEvent.data });
    });
  }

  return {
    close: shutdown,
    getState: () => state
  };
}

// ───────────────────────────── 客户端接口 ─────────────────────────────

export interface KnowledgeClient {
  // D-6 作者级「信任自动标」设置（默认 off；只读写本人）
  fetchSettings(): Promise<KnowledgeSettings>;
  updateSettings(input: UpdateKnowledgeSettingsRequest): Promise<KnowledgeSettings>;

  // §6.1 条目（entries）
  fetchSummary(query?: KnowledgeSummaryQuery): Promise<KnowledgeLibrarySummary>;
  listEntries(query: KnowledgeSearchQueryInput): Promise<KnowledgeSearchResponse>;
  createEntry(input: KnowledgeEntryCreateRequest): Promise<KnowledgeEntryDetail>;
  /** R13：录入前类型检测预览（规则链路置信度映射 0.9/0.6/0.3，供三段分流） */
  detectType(input: KnowledgeDetectTypeRequest): Promise<KnowledgeDetectTypeResponse>;
  fetchEntry(entryId: string, opts?: { workId?: string }): Promise<KnowledgeEntryDetail>;
  patchEntry(entryId: string, patch: KnowledgeEntryPatchRequest): Promise<KnowledgeEntryDetail>;
  removeEntry(entryId: string): Promise<KnowledgeSoftDeleteResult>;
  restoreEntry(entryId: string): Promise<{ ok: true }>;
  purgeEntry(entryId: string): Promise<KnowledgePurgeResult>;
  restructureEntry(entryId: string, input?: KnowledgeRestructureRequest): Promise<{ job_id: string; status: KnowledgeJobStatus }>;
  setEntryFlags(entryId: string, flags: KnowledgeFlagsRequest): Promise<{ favorite: boolean; pinned: boolean }>;
  /**
   * RA-4 T05 流程 A：小说快照角色提升为知识库 character 档案。
   * confirm=false 只返回将创建的字段、缺失项与重名候选（不落库）；
   * confirm=true 落库并回写小说快照 linked_character_id / promoted_at。
   */
  promoteNovelCharacter(
    novelId: string,
    input: PromoteNovelCharacterInput
  ): Promise<PromoteNovelCharacterPreview | PromoteNovelCharacterResult>;

  // R14：批量操作（方案 C 多选：导出 / 删除 / 收藏，逐条结果 + rejected）
  batchExport(input: KnowledgeBatchExportRequest): Promise<KnowledgeBatchExportResponse>;
  batchDelete(input: KnowledgeBatchDeleteRequest): Promise<KnowledgeBatchDeleteResponse>;
  batchFlags(input: KnowledgeBatchFlagsRequest): Promise<KnowledgeBatchFlagsResponse>;

  // §6.2 标签（tags）
  listTags(query: KnowledgeTagListQuery): Promise<KnowledgeTag[]>;
  createTag(input: KnowledgeTagRequest): Promise<KnowledgeTag>;
  renameTag(tagId: string, input: KnowledgeTagRenameRequest): Promise<KnowledgeTag>;
  deleteTag(tagId: string): Promise<{ ok: true }>;
  /** M3c-5 T08：标签搜索（管理页分组/搜索/使用次数/状态；受 KNOWLEDGE_TAG_V2 控制） */
  searchTags(query?: KnowledgeTagSearchQuery): Promise<KnowledgeTagSearchResponse>;
  /** M3c-5 T08：更新标签（改名/分类/说明/置顶/启用禁用；PATCH tags/:tagId） */
  updateTag(tagId: string, body: UpdateTagBody): Promise<KnowledgeTagSearchItem>;
  /** M3c-5 T08：合并标签（同域同库；POST tags/merge） */
  mergeTags(input: KnowledgeTagMergeRequest): Promise<MergeTagResponse>;

  // §6.2 条目标签建议（M3c-5 T08）
  /** M3c-5 T08：手动标签建议（默认只返回不写库；apply_prefill=true 时 ≥0.8 写入） */
  suggestEntryTags(entryId: string, input?: KnowledgeTagSuggestRequest): Promise<KnowledgeTagSuggestResponse>;
  /** M3c-5 T08：条目待处理建议列表（默认 pending） */
  listEntryTagSuggestions(entryId: string, query?: KnowledgeTagSuggestionListQuery): Promise<KnowledgeTagSuggestion[]>;
  /** M3c-5 T08：采纳/忽略建议（同一 (id, action) 幂等，反向操作 409） */
  decideEntryTagSuggestions(entryId: string, input: KnowledgeTagSuggestionDecideRequest): Promise<KnowledgeTagSuggestionDecideResponse>;
  /** M3c-5 T10：解析本轮待带入条目的注入包（GET /works/:workId/knowledge/injection）；开关关闭时后端 503 */
  fetchKnowledgeInjection(workId: string, entryIds: string[]): Promise<KnowledgeInjection>;
  /** M3c-5 T13：引用预检（GET /entries/:entryId/references），删除前列出引用作品与总次数 */
  fetchReferences(entryId: string): Promise<KnowledgeReferencesPreview>;

  // §6.2 关联（links）
  listLinks(entryId: string): Promise<KnowledgeLink[]>;
  createLink(input: KnowledgeLinkCreateRequest): Promise<KnowledgeLink>;
  deleteLink(linkId: string): Promise<{ ok: true }>;

  // §6.2 作品引用（refs）
  listRefs(workId: string): Promise<KnowledgeEntrySummary[]>;
  createRefs(workId: string, input: KnowledgeRefCreateRequest): Promise<KnowledgeEntrySummary[]>;
  removeRef(workId: string, refId: string): Promise<{ ok: true }>;
  setRefFlags(workId: string, refId: string, flags: KnowledgeFlagsRequest): Promise<{ id: string; favorite: boolean; pinned: boolean }>;
  copyRef(workId: string, refId: string, input?: KnowledgeRefCopyRequest): Promise<KnowledgeEntryDetail>;

  // §6.3 作业与 SSE
  listJobs(query?: KnowledgeJobListQuery): Promise<KnowledgeJobListResponse>;
  getJob(jobId: string): Promise<KnowledgeJob>;
  subscribeJobEvents(jobId: string, options: KnowledgeJobSubscribeOptions): KnowledgeJobStream;
  /** 接口契约 §5.7.2：创建库务 Job（kind=kb.*，返回父 job_id；执行走 knowledge-jobs 队列） */
  createAgentJob(input: KnowledgeAgentJobCreateRequest): Promise<KnowledgeAgentJobCreateResponse>;
  /** 接口契约 §5.7.5：应用建议（fields 缺省按 kind 全量，tag_mode 缺省 merge_empty_only） */
  applyAgentJob(jobId: string, input: KnowledgeJobApplyRequest): Promise<KnowledgeJobConsumeResponse>;
  /** 接口契约 §5.7.5：驳回建议（不写库，重复 dismiss 200 回放） */
  dismissAgentJob(jobId: string): Promise<KnowledgeJobConsumeResponse>;

  // §6.4 上传
  uploadFiles(input: KnowledgeUploadInput): Promise<KnowledgeUploadResponse>;

  // §6.5 Markdown 导入导出
  exportKnowledge(input: KnowledgeExportRequest): Promise<KnowledgeExportResult>;
  downloadExport(jobId: string): Promise<Blob>;
  previewImport(files: File[], opts: KnowledgeImportPreviewOptions): Promise<KnowledgeImportPreviewResponse>;
  commitImport(input: KnowledgeImportCommitRequest, idempotencyKey?: string): Promise<KnowledgeImportCommitResult>;

  // §6.6 整库备份 / 恢复
  createBackup(input: KnowledgeBackupCreateRequest): Promise<KnowledgeBackupResult>;
  downloadBackup(jobId: string): Promise<Blob>;
  previewRestore(file: File): Promise<KnowledgeRestorePreviewResponse>;
  commitRestore(input: KnowledgeRestoreCommitRequest, idempotencyKey?: string): Promise<KnowledgeRestoreCommitResult>;
}

export const knowledgeClient: KnowledgeClient = {
  // ── D-6 设置（作者偏好，非运行态开关；PUT 由 apiRequest 自动带 x-csrf-token） ──
  async fetchSettings(): Promise<KnowledgeSettings> {
    return apiRequest<KnowledgeSettings>(`${root}/settings`, knowledgeSettingsSchema, { method: 'GET' });
  },

  async updateSettings(input): Promise<KnowledgeSettings> {
    const body = updateKnowledgeSettingsRequestSchema.parse(input);
    return apiRequest<KnowledgeSettings>(`${root}/settings`, knowledgeSettingsSchema, json('PUT', body));
  },

  // ── 条目 ──
  async fetchSummary(query): Promise<KnowledgeLibrarySummary> {
    const parsed = knowledgeSummaryQuerySchema.parse(query ?? {});
    const qs = searchParams({ ...parsed });
    return apiRequest<KnowledgeLibrarySummary>(`${root}/summary${qs}`, knowledgeLibrarySummarySchema, { method: 'GET' });
  },

  async listEntries(query: KnowledgeSearchQueryInput): Promise<KnowledgeSearchResponse> {
    const parsed = knowledgeSearchQuerySchema.parse(query);
    const qs = searchParams({ ...parsed });
    return apiRequest<KnowledgeSearchResponse>(`${root}/entries${qs}`, knowledgeSearchResponseSchema, { method: 'GET' });
  },

  async createEntry(input): Promise<KnowledgeEntryDetail> {
    const body = knowledgeEntryCreateRequestSchema.parse(input);
    return apiRequest<KnowledgeEntryDetail>(`${root}/entries`, knowledgeEntryDetailSchema, json('POST', body));
  },

  /** R13：录入前类型检测预览（规则链路置信度映射 0.9/0.6/0.3，供三段分流） */
  async detectType(input: KnowledgeDetectTypeRequest): Promise<KnowledgeDetectTypeResponse> {
    const body = knowledgeDetectTypeRequestSchema.parse(input);
    return apiRequest<KnowledgeDetectTypeResponse>(`${root}/detect-type`, knowledgeDetectTypeResponseSchema, json('POST', body));
  },

  async fetchEntry(entryId, opts): Promise<KnowledgeEntryDetail> {
    const qs = opts?.workId ? `?work_id=${part(opts.workId)}` : '';
    return apiRequest<KnowledgeEntryDetail>(`${root}/entries/${part(entryId)}${qs}`, knowledgeEntryDetailSchema, { method: 'GET' });
  },

  async patchEntry(entryId, patch): Promise<KnowledgeEntryDetail> {
    const body = knowledgeEntryPatchRequestSchema.parse(patch);
    return apiRequest<KnowledgeEntryDetail>(`${root}/entries/${part(entryId)}`, knowledgeEntryDetailSchema, json('PATCH', body));
  },

  async removeEntry(entryId): Promise<KnowledgeSoftDeleteResult> {
    return apiRequest<KnowledgeSoftDeleteResult>(`${root}/entries/${part(entryId)}`, knowledgeSoftDeleteResultSchema, { method: 'DELETE' });
  },

  async restoreEntry(entryId): Promise<{ ok: true }> {
    return apiRequest<{ ok: true }>(`${root}/entries/${part(entryId)}/restore`, okSchema, { method: 'POST' });
  },

  async purgeEntry(entryId): Promise<KnowledgePurgeResult> {
    const body = knowledgeEntryPurgeRequestSchema.parse({ confirm: true });
    return apiRequest<KnowledgePurgeResult>(`${root}/entries/${part(entryId)}/permanent`, knowledgePurgeResultSchema, json('DELETE', body));
  },

  async restructureEntry(entryId, input): Promise<{ job_id: string; status: KnowledgeJobStatus }> {
    const body = knowledgeRestructureRequestSchema.parse(input ?? {});
    return apiRequest<{ job_id: string; status: KnowledgeJobStatus }>(`${root}/entries/${part(entryId)}/restructure`, restructureResultSchema, json('POST', body));
  },

  async setEntryFlags(entryId, flags): Promise<{ favorite: boolean; pinned: boolean }> {
    const body = knowledgeFlagsRequestSchema.parse(flags);
    return apiRequest<{ favorite: boolean; pinned: boolean }>(`${root}/entries/${part(entryId)}/flags`, entryFlagsSchema, json('PUT', body));
  },

  // RA-4 T05 流程 A：预览（confirm=false）与提交（confirm=true）共用同一端点。
  // D-4：请求体由同一契约 schema 校验，tags（≤20，展示名/slug 兼容）与 tag_scope 随入参透传；
  // 响应 tags / tag_refs 必须同序一一对应，不一致或超限时抛可读错误，不静默按错位数据处理。
  async promoteNovelCharacter(novelId, input): Promise<PromoteNovelCharacterPreview | PromoteNovelCharacterResult> {
    const body = promoteNovelCharacterRequestSchema.parse(input);
    const raw = await apiRequest<unknown>(
      `${root}/novels/${part(novelId)}/characters/promote`,
      z.unknown(),
      json('POST', body)
    );
    // 超限检查先于契约解析：schema 的长度上限报错文案对用户不可读
    const rawTags = (raw as { tags?: unknown } | null)?.tags;
    if (Array.isArray(rawTags) && rawTags.length > PROMOTION_RESPONSE_TAG_MAX) {
      throw new ApiError(
        502,
        'PROMOTION_TAGS_OVER_LIMIT',
        `服务端返回标签 ${rawTags.length} 个，超过上限 ${PROMOTION_RESPONSE_TAG_MAX}，请刷新后重试。`,
        undefined,
        ''
      );
    }
    const result = promoteNovelCharacterPreviewSchema.or(promoteNovelCharacterResultSchema).parse(raw);
    const issue = promotionTagRefIssue(result.tags, result.tag_refs);
    if (issue !== null) {
      throw new ApiError(502, 'PROMOTION_TAG_REFS_MISMATCH', issue, undefined, '');
    }
    return result;
  },

  // R14：批量操作（方案 C §6.4 多选：导出 / 删除 / 收藏）
  async batchExport(input: KnowledgeBatchExportRequest): Promise<KnowledgeBatchExportResponse> {
    const body = knowledgeBatchExportRequestSchema.parse(input);
    return apiRequest<KnowledgeBatchExportResponse>(`${root}/entries/batch/export`, knowledgeBatchExportResponseSchema, json('POST', body));
  },

  async batchDelete(input: KnowledgeBatchDeleteRequest): Promise<KnowledgeBatchDeleteResponse> {
    const body = knowledgeBatchDeleteRequestSchema.parse(input);
    return apiRequest<KnowledgeBatchDeleteResponse>(`${root}/entries/batch/delete`, knowledgeBatchDeleteResponseSchema, json('POST', body));
  },

  async batchFlags(input: KnowledgeBatchFlagsRequest): Promise<KnowledgeBatchFlagsResponse> {
    const body = knowledgeBatchFlagsRequestSchema.parse(input);
    return apiRequest<KnowledgeBatchFlagsResponse>(`${root}/entries/batch/flags`, knowledgeBatchFlagsResponseSchema, json('POST', body));
  },

  // ── 标签 ──
  async listTags(query): Promise<KnowledgeTag[]> {
    const parsed = knowledgeTagListQuerySchema.parse(query);
    const qs = searchParams({ ...parsed });
    return apiRequest<KnowledgeTag[]>(`${root}/tags${qs}`, knowledgeTagSchema.array(), { method: 'GET' });
  },

  async createTag(input): Promise<KnowledgeTag> {
    const body = knowledgeTagRequestSchema.parse(input);
    return apiRequest<KnowledgeTag>(`${root}/tags`, knowledgeTagSchema, json('POST', body));
  },

  async renameTag(tagId, input): Promise<KnowledgeTag> {
    const body = knowledgeTagRenameRequestSchema.parse(input);
    return apiRequest<KnowledgeTag>(`${root}/tags/${part(tagId)}`, knowledgeTagSchema, json('PATCH', body));
  },

  async deleteTag(tagId): Promise<{ ok: true }> {
    return apiRequest<{ ok: true }>(`${root}/tags/${part(tagId)}`, okSchema, { method: 'DELETE' });
  },

  // M3c-5 T08：标签搜索 / 更新 / 合并（管理页治理，受 KNOWLEDGE_TAG_V2 控制）
  async searchTags(query): Promise<KnowledgeTagSearchResponse> {
    const parsed = knowledgeTagSearchQuerySchema.parse(query ?? {});
    const qs = searchParams({ ...parsed });
    return apiRequest<KnowledgeTagSearchResponse>(`${root}/tags/search${qs}`, knowledgeTagSearchResponseSchema, { method: 'GET' });
  },

  async updateTag(tagId, body: UpdateTagBody): Promise<KnowledgeTagSearchItem> {
    const parsed = updateTagBodySchema.parse(body);
    return apiRequest<KnowledgeTagSearchItem>(`${root}/tags/${part(tagId)}`, knowledgeTagSearchItemSchema, json('PATCH', parsed));
  },

  async mergeTags(input: KnowledgeTagMergeRequest): Promise<MergeTagResponse> {
    const body = knowledgeTagMergeRequestSchema.parse(input);
    return apiRequest<MergeTagResponse>(`${root}/tags/merge`, mergeTagResponseSchema, json('POST', body));
  },

  // M3c-5 T08：条目标签建议（建议 / 列表 / 采纳）
  async suggestEntryTags(entryId, input): Promise<KnowledgeTagSuggestResponse> {
    // apply_prefill 全 optional：缺省时 body 为 {}，即不发该字段
    const body = knowledgeTagSuggestRequestSchema.parse(input ?? {});
    return apiRequest<KnowledgeTagSuggestResponse>(
      `${root}/entries/${part(entryId)}/tags/suggest`,
      knowledgeTagSuggestResponseSchema,
      json('POST', body)
    );
  },

  async listEntryTagSuggestions(entryId, query): Promise<KnowledgeTagSuggestion[]> {
    const parsed = knowledgeTagSuggestionListQuerySchema.parse(query ?? {});
    const qs = searchParams({ ...parsed });
    return apiRequest<KnowledgeTagSuggestion[]>(`${root}/entries/${part(entryId)}/tags/suggestions${qs}`, knowledgeTagSuggestionSchema.array(), { method: 'GET' });
  },

  async decideEntryTagSuggestions(entryId, input: KnowledgeTagSuggestionDecideRequest): Promise<KnowledgeTagSuggestionDecideResponse> {
    const body = knowledgeTagSuggestionDecideRequestSchema.parse(input);
    return apiRequest<KnowledgeTagSuggestionDecideResponse>(
      `${root}/entries/${part(entryId)}/tags/suggestions/decide`,
      knowledgeTagSuggestionDecideResponseSchema,
      json('POST', body)
    );
  },

  // M3c-5 T10：生成前知识注入解析（端点在 /works/:workId/knowledge 下，与作品引用同前缀）
  async fetchKnowledgeInjection(workId: string, entryIds: string[]): Promise<KnowledgeInjection> {
    // 契约只接受逗号分隔的单个 entry_ids 字符串（内部再 split/trim），故这里先 join
    const parsed = knowledgeInjectionQuerySchema.parse({ entry_ids: entryIds.join(',') });
    const qs = searchParams({ entry_ids: parsed.entry_ids.join(',') });
    return apiRequest<KnowledgeInjection>(`${workRoot(workId)}/injection${qs}`, knowledgeInjectionSchema, { method: 'GET' });
  },

  // ── M3c-5 T13：引用预检（02 §4，删除前列出引用作品与总次数）──
  async fetchReferences(entryId): Promise<KnowledgeReferencesPreview> {
    return apiRequest<KnowledgeReferencesPreview>(`${root}/entries/${part(entryId)}/references`, knowledgeReferencesPreviewSchema, { method: 'GET' });
  },

  // ── 关联 ──
  async listLinks(entryId): Promise<KnowledgeLink[]> {
    return apiRequest<KnowledgeLink[]>(`${root}/entries/${part(entryId)}/links`, knowledgeLinkSchema.array(), { method: 'GET' });
  },

  async createLink(input): Promise<KnowledgeLink> {
    const body = knowledgeLinkCreateRequestSchema.parse(input);
    return apiRequest<KnowledgeLink>(`${root}/links`, knowledgeLinkSchema, json('POST', body));
  },

  async deleteLink(linkId): Promise<{ ok: true }> {
    return apiRequest<{ ok: true }>(`${root}/links/${part(linkId)}`, okSchema, { method: 'DELETE' });
  },

  // ── 作品引用 ──
  async listRefs(workId): Promise<KnowledgeEntrySummary[]> {
    return apiRequest<KnowledgeEntrySummary[]>(`${workRoot(workId)}/refs`, knowledgeEntrySummarySchema.array(), { method: 'GET' });
  },

  async createRefs(workId, input): Promise<KnowledgeEntrySummary[]> {
    const body = knowledgeRefCreateRequestSchema.parse(input);
    return apiRequest<KnowledgeEntrySummary[]>(`${workRoot(workId)}/refs`, knowledgeEntrySummarySchema.array(), json('POST', body));
  },

  async removeRef(workId, refId): Promise<{ ok: true }> {
    return apiRequest<{ ok: true }>(`${workRoot(workId)}/refs/${part(refId)}`, okSchema, { method: 'DELETE' });
  },

  async setRefFlags(workId, refId, flags): Promise<{ id: string; favorite: boolean; pinned: boolean }> {
    const body = knowledgeFlagsRequestSchema.parse(flags);
    return apiRequest<{ id: string; favorite: boolean; pinned: boolean }>(`${workRoot(workId)}/refs/${part(refId)}/flags`, refFlagsSchema, json('PUT', body));
  },

  async copyRef(workId, refId, input): Promise<KnowledgeEntryDetail> {
    const body = input !== undefined ? knowledgeRefCopyRequestSchema.parse(input) : {};
    return apiRequest<KnowledgeEntryDetail>(`${workRoot(workId)}/refs/${part(refId)}/copy`, knowledgeEntryDetailSchema, json('POST', body));
  },

  // ── 作业与 SSE ──
  async listJobs(query): Promise<KnowledgeJobListResponse> {
    const parsed = query !== undefined ? knowledgeJobListQuerySchema.parse(query) : {};
    const qs = searchParams({ ...parsed });
    return apiRequest<KnowledgeJobListResponse>(`${root}/jobs${qs}`, knowledgeJobListResponseSchema, { method: 'GET' });
  },

  async getJob(jobId): Promise<KnowledgeJob> {
    return apiRequest<KnowledgeJob>(`${root}/jobs/${part(jobId)}`, knowledgeJobSchema, { method: 'GET' });
  },

  // 接口契约 §5.7.2 / §5.7.5：库务 Job 创建与消费（挂 SessionGuard；apply/dismiss 另需 CSRF）
  async createAgentJob(input): Promise<KnowledgeAgentJobCreateResponse> {
    const body = knowledgeAgentJobCreateRequestSchema.parse(input);
    return apiRequest<KnowledgeAgentJobCreateResponse>(`${root}/jobs`, knowledgeAgentJobCreateResponseSchema, json('POST', body));
  },

  async applyAgentJob(jobId, input): Promise<KnowledgeJobConsumeResponse> {
    const body = knowledgeJobApplyRequestSchema.parse(input);
    return apiRequest<KnowledgeJobConsumeResponse>(
      `${root}/jobs/${part(jobId)}/apply`,
      knowledgeJobConsumeResponseSchema,
      json('POST', body)
    );
  },

  async dismissAgentJob(jobId): Promise<KnowledgeJobConsumeResponse> {
    return apiRequest<KnowledgeJobConsumeResponse>(
      `${root}/jobs/${part(jobId)}/dismiss`,
      knowledgeJobConsumeResponseSchema,
      json('POST')
    );
  },

  subscribeJobEvents,

  // ── 上传 ──
  async uploadFiles(input): Promise<KnowledgeUploadResponse> {
    const form = new FormData();
    for (const file of input.files) form.append('files', file);
    form.append('scope', input.scope);
    if (input.work_id !== undefined) form.append('work_id', input.work_id);
    if (input.entry_type !== undefined) form.append('entry_type', input.entry_type);
    if (input.idempotency_key !== undefined) form.append('idempotency_key', input.idempotency_key);
    const response = await fetchRaw(`${root}/uploads`, { method: 'POST', body: form });
    const jsonBody = (await response.json()) as { data?: unknown };
    return knowledgeUploadResponseSchema.parse(jsonBody.data);
  },

  // ── Markdown 导入导出 ──
  async exportKnowledge(input): Promise<KnowledgeExportResult> {
    const body = knowledgeExportRequestSchema.parse(input);
    return apiRequest<KnowledgeExportResult>(`${root}/exports`, knowledgeExportResultSchema, json('POST', body));
  },

  async downloadExport(jobId): Promise<Blob> {
    const response = await fetchRaw(`${root}/exports/${part(jobId)}/download`);
    return response.blob();
  },

  async previewImport(files, opts): Promise<KnowledgeImportPreviewResponse> {
    const form = new FormData();
    for (const file of files) form.append('files', file);
    form.append('scope', opts.scope);
    if (opts.work_id !== undefined) form.append('work_id', opts.work_id);
    if (opts.idempotency_key !== undefined) form.append('idempotency_key', opts.idempotency_key);
    const response = await fetchRaw(`${root}/imports/preview`, { method: 'POST', body: form });
    const jsonBody = (await response.json()) as { data?: unknown };
    return knowledgeImportPreviewResponseSchema.parse(jsonBody.data);
  },

  async commitImport(input, idempotencyKey): Promise<KnowledgeImportCommitResult> {
    const body = knowledgeImportCommitRequestSchema.parse(input);
    const headers = idempotencyKey !== undefined ? { 'Idempotency-Key': idempotencyKey } : undefined;
    return apiRequest<KnowledgeImportCommitResult>(`${root}/imports/commit`, knowledgeImportCommitResultSchema, json('POST', body, headers));
  },

  // ── 整库备份 / 恢复 ──
  async createBackup(input): Promise<KnowledgeBackupResult> {
    const body = knowledgeBackupCreateRequestSchema.parse(input);
    return apiRequest<KnowledgeBackupResult>(`${root}/backups`, knowledgeBackupResultSchema, json('POST', body));
  },

  async downloadBackup(jobId): Promise<Blob> {
    const response = await fetchRaw(`${root}/backups/${part(jobId)}/download`);
    return response.blob();
  },

  async previewRestore(file): Promise<KnowledgeRestorePreviewResponse> {
    const form = new FormData();
    form.append('file', file);
    const response = await fetchRaw(`${root}/backups/restore/preview`, { method: 'POST', body: form });
    const jsonBody = (await response.json()) as { data?: unknown };
    return knowledgeRestorePreviewResponseSchema.parse(jsonBody.data);
  },

  async commitRestore(input, idempotencyKey): Promise<KnowledgeRestoreCommitResult> {
    const body = knowledgeRestoreCommitRequestSchema.parse(input);
    const headers = idempotencyKey !== undefined ? { 'Idempotency-Key': idempotencyKey } : undefined;
    return apiRequest<KnowledgeRestoreCommitResult>(`${root}/backups/restore/commit`, knowledgeRestoreCommitResultSchema, json('POST', body, headers));
  }
};

// ═══════════════════════════════════════════════════════════════════════════
// 【T36 旧代码处置将移除】旧一代兼容导出 —— 供 knowledge-panel.tsx /
// knowledge-page.tsx 及其测试使用。这些函数映射到 v1.1 新端点并做形状适配，
// 不破坏旧调用方（panel 仍按旧 schema 消费返回）。签名严格对齐旧一代契约
// 类型（@deprecated 区），确保 panel/page 编译不破坏。
// ═══════════════════════════════════════════════════════════════════════════

/** @deprecated T36 将移除。旧一代录入预览：v1.1 直接创建并返回 detail，适配旧 CreateEntryResult 形状。 */
export async function createEntryPreview(input: CreateKnowledgeEntryRequest): Promise<{
  status: 'saved' | 'preview' | 'type_uncertain';
  id?: string;
  type?: string;
  title?: string;
  structured?: Record<string, unknown> | null;
  tags?: string[];
  degraded?: boolean;
}> {
  const detail = await knowledgeClient.createEntry({
    scope: 'global',
    entry_type: input.type === 'auto' ? undefined : (input.type as KnowledgeEntryCreateRequest['entry_type']),
    title: input.title,
    text: input.raw_content
  });
  return {
    status: 'saved',
    id: detail.id,
    type: detail.entry_type,
    title: detail.title,
    structured: detail.structured,
    tags: detail.tags
  };
}

/** @deprecated T36 将移除。旧一代确认入库：适配为新 createEntry。 */
export async function commitEntry(_id: string, input: CommitKnowledgeEntryRequest): Promise<KnowledgeEntryDetail> {
  return knowledgeClient.createEntry({
    scope: 'global',
    entry_type: input.type as KnowledgeEntryCreateRequest['entry_type'],
    title: input.title,
    text: input.raw_content,
    tags: input.tags,
    allow_structure: true
  });
}

/** @deprecated T36 将移除。旧一代检索：映射新 listEntries 到旧 SearchKnowledgeResponse。 */
export async function searchEntries(query: SearchKnowledgeRequest): Promise<SearchKnowledgeResponse> {
  const res = await knowledgeClient.listEntries({
    scope: 'global',
    keyword: query.keyword,
    types: query.type ? [query.type as KnowledgeEntryType] : undefined,
    time_field: 'created_at',
    limit: query.page_size ?? 20
  });
  return {
    items: res.items.map((item) => ({
      id: item.id,
      type: (item.entry_type === 'setting' ? 'article' : item.entry_type) as SearchKnowledgeResponse['items'][number]['type'],
      title: item.title,
      tags: item.tags,
      created_at: item.created_at
    })),
    total: res.total
  };
}

/** @deprecated T36 将移除。旧一代详情：映射新 fetchEntry 到旧 KnowledgeEntry。 */
export async function getEntry(id: string): Promise<KnowledgeEntry> {
  const detail = await knowledgeClient.fetchEntry(id);
  return {
    id: detail.id,
    author_id: '',
    type: detail.entry_type as KnowledgeType,
    title: detail.title,
    source: 'manual',
    raw_content: detail.original_text,
    structured: (detail.structured ?? {}) as Record<string, unknown>,
    tags: detail.tags,
    links: [],
    content_hash: detail.content_hash,
    created_at: detail.created_at,
    updated_at: detail.updated_at
  };
}

/** @deprecated T36 将移除。旧一代更新：适配为新 patchEntry。 */
export async function updateEntry(id: string, input: UpdateKnowledgeEntryRequest): Promise<KnowledgeEntryDetail> {
  return knowledgeClient.patchEntry(id, {
    title: input.title,
    ...(input.structured !== undefined ? { structured: input.structured as KnowledgeEntryPatchRequest['structured'] } : {}),
    tags: input.tags
  });
}

/** @deprecated T36 将移除。旧一代删除：适配为新 removeEntry。 */
export async function deleteEntry(id: string): Promise<{ ok: boolean }> {
  await knowledgeClient.removeEntry(id);
  return { ok: true };
}

/** @deprecated T36 将移除。旧一代关联：v1.1 由自动关联替代，返回空关联列表。 */
export async function linkEntry(id: string, _input: LinkKnowledgeRequest): Promise<{ id: string; links: string[] }> {
  return { id, links: [] };
}

/** @deprecated T36 将移除。旧一代大纲提取：适配为新 restructureEntry（novel）。 */
export async function extractOutline(input: ExtractOutlineRequest): Promise<{ novel_id: string; outline?: unknown; error?: string }> {
  await knowledgeClient.restructureEntry(input.novel_id, { entry_type: 'novel' });
  return { novel_id: input.novel_id };
}

/** @deprecated T36 将移除。旧一代导出：适配为新 exportKnowledge（异步作业，无同步内容）。 */
export async function exportMarkdown(_input: ExportKnowledgeMarkdownRequest): Promise<ExportKnowledgeMarkdownResponse> {
  return { mode: 'single', total: 0 };
}

/** @deprecated T36 将移除。旧一代导入预览：适配为新 previewImport（文件流），返回空预览。 */
export async function importPreview(_input: ImportKnowledgePreviewRequest): Promise<ImportKnowledgePreviewResponse> {
  return { items: [] };
}

/** @deprecated T36 将移除。旧一代导入提交：返回空统计。 */
export async function importMarkdown(_input: ImportKnowledgeRequest): Promise<ImportKnowledgeResult> {
  return { total: 0, success: 0, failed: 0, failed_items: [], created: 0, updated: 0 };
}

/** @deprecated T36 将移除。旧一代 Markdown 校验：返回未实现。 */
export async function validateMarkdown(_input: ValidateKnowledgeMarkdownRequest): Promise<ValidateKnowledgeMarkdownResponse> {
  return { valid: false, reason: '旧一代校验端点已废弃，请改用导入预览' };
}

// 复用导出，供 T36 前类型引用
export { knowledgeErrorCode };
export type { KnowledgeJobKind };
export { knowledgeJobEventSchema };
