import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { ApiError } from '../api/client';
import {
  knowledgeClient,
  type KnowledgeClient,
  type KnowledgeSoftDeleteResult,
  type KnowledgePurgeResult,
  type KnowledgeExportResult,
  type KnowledgeImportCommitResult,
  type KnowledgeBackupResult,
  type KnowledgeRestoreCommitResult,
  type KnowledgeUploadInput,
  type KnowledgeImportPreviewOptions
} from './knowledge-client';
import {
  knowledgeReducer,
  knowledgeInitialState,
  knowledgeCacheKey,
  mergeJobEvent,
  applyEntryOptimistic,
  revertEntryOptimistic,
  knowledgeErrorMessage,
  type KnowledgeState,
  type KnowledgeAction
} from './knowledge-state';
import type {
  KnowledgeEntrySummary,
  KnowledgeEntryDetail,
  KnowledgeTag,
  KnowledgeLink,
  KnowledgeJob,
  KnowledgeJobEvent,
  KnowledgeJobProgress,
  KnowledgeScope,
  KnowledgeEntryType,
  KnowledgeSearchResponse
} from '@storyforge/contracts';

// ───────────────────────────── mock 基础设施 ─────────────────────────────

const { apiRequestMock, fetchMock } = vi.hoisted(() => ({
  apiRequestMock: vi.fn(),
  fetchMock: vi.fn()
}));
vi.mock('../api/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../api/client')>();
  return { ...actual, apiRequest: apiRequestMock };
});

// 全局 EventSource mock（SSE）
class MockEventSource {
  static instances: MockEventSource[] = [];
  url: string;
  withCredentials: boolean;
  onopen: (() => void) | null = null;
  onerror: (() => void) | null = null;
  onmessage: ((event: MessageEvent<string>) => void) | null = null;
  listeners = new Map<string, (event: MessageEvent<string>) => void>();
  closed = false;
  constructor(url: string, init?: EventSourceInit) {
    this.url = url;
    this.withCredentials = init?.withCredentials ?? false;
    MockEventSource.instances.push(this);
  }
  addEventListener(type: string, listener: (event: MessageEvent<string>) => void): void {
    this.listeners.set(type, listener);
  }
  close(): void {
    this.closed = true;
  }
  emit(type: string, data: string, lastEventId: string | null = null): void {
    const handler = type === 'message' ? this.onmessage : this.listeners.get(type);
    if (handler) handler({ data, lastEventId } as MessageEvent<string>);
  }
}

// ───────────────────────────── fixtures ─────────────────────────────

const UUID = '11111111-1111-4111-8111-111111111111';
const UUID2 = '22222222-2222-4222-8222-222222222222';
const WORK_ID = '33333333-3333-4333-8333-333333333333';
const TS = '2026-01-01T00:00:00.000Z';

const summaryFixture: KnowledgeEntrySummary = {
  kind: 'entry',
  id: UUID,
  entry_type: 'article',
  title: '测试条目',
  excerpt: '摘要文本',
  tags: ['tag1'],
  structure_status: 'ready',
  outline_status: 'ready',
  type_source: 'manual',
  favorite: false,
  pinned: false,
  created_at: TS,
  updated_at: TS
};

const detailFixture: KnowledgeEntryDetail = {
  ...summaryFixture,
  original_text: '原文内容',
  structured: null,
  outline: null,
  version: 1,
  content_hash: 'abcdef'
};

const tagFixture: KnowledgeTag = { id: UUID, name: 'tag1', entry_count: 1 };

const linkFixture: KnowledgeLink = {
  id: UUID,
  source_entry_id: UUID,
  target_entry_id: UUID,
  kind: 'manual',
  source_title: '源',
  target_title: '目标',
  created_at: TS
};

const progressFixture: KnowledgeJobProgress = { stage: 'start', processed: 0, total: 0, percent: 0 };

const jobFixture: KnowledgeJob = {
  id: UUID,
  kind: 'structure',
  status: 'queued',
  library_scope: 'global',
  progress: progressFixture,
  result: {},
  error: null,
  created_at: TS,
  finished_at: null
};

const eventFixture: KnowledgeJobEvent = {
  seq: 1,
  type: 'progress',
  job_id: UUID,
  progress: progressFixture,
  at: TS
};

// apiRequest mock：按 URL 返回预设响应
function mockApi(data: unknown): void {
  apiRequestMock.mockResolvedValue(data);
}

/** RA-4 T05 / D-4：小说角色提升预览响应（tags / tag_refs / tag_scope 为必填） */
function promotePreview(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    status: 'preview',
    novel_id: UUID,
    character_index: 0,
    snapshot: { name: '林远', description: '青云城少年' },
    fields: { name: '林远', identity: '', personality: [], background: '青云城少年', relationships: [] },
    missing_fields: ['identity', 'personality', 'background'],
    candidates: [],
    current_link: null,
    tags: [],
    tag_refs: [],
    tag_scope: { work_id: null, entity_work_id: null },
    ...overrides
  };
}

// 读取 apiRequest 第 N 次调用的 (path, schema, init)
function callAt(index: number): { path: string; init: RequestInit | undefined } {
  const [path, , init] = apiRequestMock.mock.calls[index] as [string, unknown, RequestInit | undefined];
  return { path, init };
}

// 读取 fetch 第 N 次调用的 (url, init)（fetchRaw：multipart 上传 / 二进制下载）
function fetchCallAt(index: number): { url: string; init: RequestInit | undefined } {
  const [url, init] = fetchMock.mock.calls[index] as [string, RequestInit | undefined];
  return { url, init };
}

beforeEach(() => {
  apiRequestMock.mockReset();
  fetchMock.mockReset();
  MockEventSource.instances = [];
  vi.stubGlobal('EventSource', MockEventSource);
  vi.stubGlobal('fetch', fetchMock);
  fetchMock.mockResolvedValue(new Response(JSON.stringify({ data: {} }), { status: 200, headers: { 'Content-Type': 'application/json' } }));
});

afterEach(() => {
  vi.unstubAllGlobals();
});

// ───────────────────────────── client：端点封装 ─────────────────────────────

describe('knowledgeClient 端点封装', () => {
  it('暴露 40 个端点方法', () => {
    const methods = [
      'fetchSettings', 'updateSettings',
      'fetchSummary', 'listEntries', 'createEntry', 'fetchEntry', 'patchEntry', 'removeEntry',
      'restoreEntry', 'purgeEntry', 'restructureEntry', 'setEntryFlags', 'promoteNovelCharacter',
      'listTags', 'createTag', 'renameTag', 'deleteTag',
      'listLinks', 'createLink', 'deleteLink',
      'listRefs', 'createRefs', 'removeRef', 'setRefFlags', 'copyRef',
      'listJobs', 'getJob', 'subscribeJobEvents',
      'createAgentJob', 'applyAgentJob', 'dismissAgentJob',
      'uploadFiles', 'exportKnowledge', 'downloadExport',
      'previewImport', 'commitImport',
      'createBackup', 'downloadBackup', 'previewRestore', 'commitRestore'
    ];
    for (const m of methods) {
      expect(typeof (knowledgeClient as unknown as Record<string, unknown>)[m]).toBe('function');
    }
  });

  it('fetchSettings 调用 GET /settings 并解析 trust_auto_tag（D-6）', async () => {
    mockApi({ trust_auto_tag: false });
    const res = await knowledgeClient.fetchSettings();
    expect(res).toEqual({ trust_auto_tag: false });
    const { path, init } = callAt(0);
    expect(path).toBe('/api/v1/knowledge/settings');
    expect(init?.method ?? 'GET').toBe('GET');
  });

  it('updateSettings 调用 PUT /settings 且只提交 trust_auto_tag（D-6）', async () => {
    mockApi({ trust_auto_tag: true });
    const res = await knowledgeClient.updateSettings({ trust_auto_tag: true });
    expect(res).toEqual({ trust_auto_tag: true });
    const { path, init } = callAt(0);
    expect(path).toBe('/api/v1/knowledge/settings');
    expect(init?.method).toBe('PUT');
    expect(JSON.parse(init?.body as string)).toEqual({ trust_auto_tag: true });
  });

  it('fetchSummary 调用 GET /summary 并解析', async () => {
    const data = { global: { entries: 1, trash: 0, references: 2 }, work: null };
    mockApi(data);
    const res = await knowledgeClient.fetchSummary();
    expect(res).toEqual(data);
    const { path, init } = callAt(0);
    expect(path).toBe('/api/v1/knowledge/summary');
    expect(init?.method ?? 'GET').toBe('GET');
  });

  it('fetchSummary 带 work_id 追加查询参数', async () => {
    mockApi({ global: { entries: 1, trash: 0, references: 2 }, work: null });
    await knowledgeClient.fetchSummary({ work_id: UUID });
    const { path } = callAt(0);
    expect(path).toBe(`/api/v1/knowledge/summary?work_id=${UUID}`);
  });

  it('listEntries 用 parse 后的 query 构造 URLSearchParams（含默认 time_field/limit）', async () => {
    mockApi({ items: [summaryFixture], total: 1, next_cursor: null });
    await knowledgeClient.listEntries({ scope: 'global', types: ['article'], limit: 10 });
    const { path } = callAt(0);
    expect(path).toBe('/api/v1/knowledge/entries?scope=global&types=article&time_field=created_at&limit=10');
  });

  it('listEntries 回收站视图传 deleted=true', async () => {
    mockApi({ items: [summaryFixture], total: 1, next_cursor: null });
    await knowledgeClient.listEntries({ scope: 'global', deleted: true });
    const { path } = callAt(0);
    expect(path).toContain('deleted=true');
  });

  it('createEntry 调用 POST /entries 并传 JSON body', async () => {
    mockApi(detailFixture);
    const res = await knowledgeClient.createEntry({ scope: 'global', text: '内容', entry_type: 'article', title: '标题' });
    expect(res).toEqual(detailFixture);
    const { path, init } = callAt(0);
    expect(path).toBe('/api/v1/knowledge/entries');
    expect(init?.method).toBe('POST');
    expect(JSON.parse(init?.body as string)).toMatchObject({ scope: 'global', text: '内容', entry_type: 'article', title: '标题' });
  });

  // RA-4 T05 流程 A：小说快照角色提升（预览 confirm=false / 提交 confirm=true 同一端点）
  it('promoteNovelCharacter 预览：POST 小说角色提升端点，mode 由契约补默认 create', async () => {
    const preview = {
      status: 'preview',
      novel_id: UUID,
      character_index: 0,
      snapshot: { name: '林远', description: '青云城少年' },
      fields: { name: '林远', identity: '', personality: [], background: '青云城少年', relationships: [] },
      missing_fields: ['identity', 'personality', 'background'],
      candidates: [],
      current_link: null,
      tags: [],
      tag_refs: [],
      tag_scope: { work_id: null, entity_work_id: null }
    };
    mockApi(preview);
    const res = await knowledgeClient.promoteNovelCharacter(UUID, { character_index: 0, confirm: false });
    expect(res).toEqual(preview);
    const { path, init } = callAt(0);
    expect(path).toBe(`/api/v1/knowledge/novels/${UUID}/characters/promote`);
    expect(init?.method).toBe('POST');
    expect(JSON.parse(init?.body as string)).toEqual({ character_index: 0, mode: 'create', confirm: false });
  });

  it('promoteNovelCharacter 提交：confirm=true 透传 mode / existing_character_id / overrides', async () => {
    mockApi({
      status: 'promoted',
      novel_id: UUID,
      character_index: 0,
      character_id: UUID2,
      created: false,
      promoted_at: TS,
      tags: [],
      tag_refs: [],
      tag_scope: { work_id: null, entity_work_id: null }
    });
    const res = await knowledgeClient.promoteNovelCharacter(UUID, {
      character_index: 0,
      mode: 'merge',
      existing_character_id: UUID2,
      overrides: { identity: '青云城少年' },
      confirm: true
    });
    expect(res).toMatchObject({ status: 'promoted', created: false });
    const body = JSON.parse(callAt(0).init?.body as string);
    expect(body).toMatchObject({ mode: 'merge', existing_character_id: UUID2, confirm: true, overrides: { identity: '青云城少年' } });
  });

  // D-4 标签携带：请求透传 tags / tag_scope（≤20 由契约校验），响应 tags / tag_refs 必须同序一致
  it('promoteNovelCharacter 透传 tags 与 tag_scope 并按契约回传解析后的域', async () => {
    mockApi({
      status: 'promoted',
      novel_id: UUID,
      character_index: 0,
      character_id: UUID2,
      created: true,
      promoted_at: TS,
      tags: ['玄幻', '林远'],
      tag_refs: [
        { slug: 'xuanhuan', name: '玄幻', scope: 'work', work_id: UUID },
        { slug: 'linyuan', name: '林远', scope: 'work', work_id: UUID }
      ],
      tag_scope: { work_id: UUID, entity_work_id: UUID }
    });
    const res = await knowledgeClient.promoteNovelCharacter(UUID, {
      character_index: 0,
      tags: ['玄幻', '林远'],
      tag_scope: { work_id: UUID, entity_work_id: UUID },
      confirm: true
    });
    expect(res.tag_scope).toEqual({ work_id: UUID, entity_work_id: UUID });
    expect(JSON.parse(callAt(0).init?.body as string)).toEqual({
      character_index: 0,
      mode: 'create',
      tags: ['玄幻', '林远'],
      tag_scope: { work_id: UUID, entity_work_id: UUID },
      confirm: true
    });
  });

  it('promoteNovelCharacter 请求 tags 超过 20 个被契约拦下且不发请求', async () => {
    await expect(
      knowledgeClient.promoteNovelCharacter(UUID, {
        character_index: 0,
        tags: Array.from({ length: 21 }, (_, index) => `标签${index + 1}`),
        confirm: true
      })
    ).rejects.toThrow();
    expect(apiRequestMock).not.toHaveBeenCalled();
  });

  it('promoteNovelCharacter 响应 tag_refs 与 tags 不同序时抛可读错误', async () => {
    mockApi(
      promotePreview({
        tags: ['玄幻', '权谋'],
        tag_refs: [
          { slug: 'quanmou', name: '权谋', scope: 'work', work_id: UUID },
          { slug: 'xuanhuan', name: '玄幻', scope: 'work', work_id: UUID }
        ],
        tag_scope: { work_id: UUID, entity_work_id: UUID }
      })
    );
    await expect(
      knowledgeClient.promoteNovelCharacter(UUID, { character_index: 0, confirm: false })
    ).rejects.toMatchObject({
      code: 'PROMOTION_TAG_REFS_MISMATCH',
      message: expect.stringContaining('不同序')
    });
  });

  it('promoteNovelCharacter 响应 tag_refs 数量与 tags 不一致时抛可读错误', async () => {
    mockApi(
      promotePreview({
        tags: ['玄幻', '权谋'],
        tag_refs: [{ slug: 'xuanhuan', name: '玄幻', scope: 'work', work_id: UUID }],
        tag_scope: { work_id: UUID, entity_work_id: UUID }
      })
    );
    await expect(
      knowledgeClient.promoteNovelCharacter(UUID, { character_index: 0, confirm: false })
    ).rejects.toMatchObject({
      code: 'PROMOTION_TAG_REFS_MISMATCH',
      message: expect.stringContaining('数量不一致')
    });
  });

  it('promoteNovelCharacter 响应标签超过并集上限时抛可读错误', async () => {
    mockApi(promotePreview({ tags: Array.from({ length: 41 }, (_, index) => `标签${index + 1}`) }));
    await expect(
      knowledgeClient.promoteNovelCharacter(UUID, { character_index: 0, confirm: false })
    ).rejects.toMatchObject({
      code: 'PROMOTION_TAGS_OVER_LIMIT',
      message: expect.stringContaining('超过上限 40')
    });
  });

  it('fetchEntry 调用 GET /entries/:id', async () => {
    mockApi(detailFixture);
    await knowledgeClient.fetchEntry(UUID);
    const { path } = callAt(0);
    expect(path).toBe(`/api/v1/knowledge/entries/${UUID}`);
  });

  it('patchEntry 调用 PATCH /entries/:id 并带 expected_version', async () => {
    mockApi(detailFixture);
    await knowledgeClient.patchEntry(UUID, { title: '新标题', expected_version: 3 });
    const { path, init } = callAt(0);
    expect(path).toBe(`/api/v1/knowledge/entries/${UUID}`);
    expect(init?.method).toBe('PATCH');
    expect(JSON.parse(init?.body as string)).toEqual({ title: '新标题', expected_version: 3 });
  });

  it('removeEntry 调用 DELETE /entries/:id', async () => {
    const data: KnowledgeSoftDeleteResult = { id: UUID, deleted_at: TS, referenced_by: [] };
    mockApi(data);
    await knowledgeClient.removeEntry(UUID);
    const { path, init } = callAt(0);
    expect(path).toBe(`/api/v1/knowledge/entries/${UUID}`);
    expect(init?.method).toBe('DELETE');
  });

  it('restoreEntry 调用 POST /entries/:id/restore', async () => {
    mockApi({ ok: true });
    await knowledgeClient.restoreEntry(UUID);
    const { path, init } = callAt(0);
    expect(path).toBe(`/api/v1/knowledge/entries/${UUID}/restore`);
    expect(init?.method).toBe('POST');
  });

  it('purgeEntry 调用 DELETE /entries/:id/permanent 并带 confirm', async () => {
    const data: KnowledgePurgeResult = { id: UUID, purged_at: TS, referenced_by: [] };
    mockApi(data);
    await knowledgeClient.purgeEntry(UUID);
    const { path, init } = callAt(0);
    expect(path).toBe(`/api/v1/knowledge/entries/${UUID}/permanent`);
    expect(init?.method).toBe('DELETE');
  });

  it('restructureEntry 调用 POST /entries/:id/restructure 并带 entry_type', async () => {
    mockApi({ job_id: UUID, status: 'queued' });
    await knowledgeClient.restructureEntry(UUID, { entry_type: 'novel' });
    const { path, init } = callAt(0);
    expect(path).toBe(`/api/v1/knowledge/entries/${UUID}/restructure`);
    expect(init?.method).toBe('POST');
    expect(JSON.parse(init?.body as string)).toEqual({ entry_type: 'novel' });
  });

  it('setEntryFlags 调用 PUT /entries/:id/flags', async () => {
    mockApi({ favorite: true, pinned: false });
    await knowledgeClient.setEntryFlags(UUID, { favorite: true });
    const { path, init } = callAt(0);
    expect(path).toBe(`/api/v1/knowledge/entries/${UUID}/flags`);
    expect(init?.method).toBe('PUT');
    expect(JSON.parse(init?.body as string)).toEqual({ favorite: true });
  });

  it('listTags 调用 GET /tags 并带 scope/work_id', async () => {
    mockApi([tagFixture]);
    await knowledgeClient.listTags({ scope: 'work', work_id: UUID });
    const { path } = callAt(0);
    expect(path).toBe(`/api/v1/knowledge/tags?scope=work&work_id=${UUID}`);
  });

  it('createTag 调用 POST /tags', async () => {
    mockApi(tagFixture);
    await knowledgeClient.createTag({ scope: 'global', name: 'tag1' });
    const { path, init } = callAt(0);
    expect(path).toBe('/api/v1/knowledge/tags');
    expect(init?.method).toBe('POST');
  });

  it('renameTag 调用 PATCH /tags/:id', async () => {
    mockApi(tagFixture);
    await knowledgeClient.renameTag(UUID, { name: 'newname' });
    const { path, init } = callAt(0);
    expect(path).toBe(`/api/v1/knowledge/tags/${UUID}`);
    expect(init?.method).toBe('PATCH');
  });

  it('deleteTag 调用 DELETE /tags/:id', async () => {
    mockApi({ ok: true });
    await knowledgeClient.deleteTag(UUID);
    const { path, init } = callAt(0);
    expect(path).toBe(`/api/v1/knowledge/tags/${UUID}`);
    expect(init?.method).toBe('DELETE');
  });

  // ── M3c-5 T08：标签治理（搜索 / 更新 / 合并）与条目建议 ──

  const tagSearchItemFixture = {
    id: UUID,
    name: 'tag1',
    slug: 'tag1',
    scope: 'author',
    work_id: null,
    category: 'theme',
    description: null,
    is_system: false,
    is_pinned: false,
    status: 'active',
    merged_into_id: null,
    usage_count: 3
  };

  const suggestionFixture = {
    id: UUID,
    entry_id: UUID,
    name: 'tag1',
    slug: 'tag1',
    category: 'theme',
    confidence: 0.9,
    source: 'rule',
    reason: null,
    status: 'pending',
    created_at: TS,
    decided_at: null
  };

  it('searchTags 调用 GET /tags/search 并解析响应', async () => {
    const data = { items: [tagSearchItemFixture], total: 1, page: 1, page_size: 20 };
    mockApi(data);
    const res = await knowledgeClient.searchTags();
    expect(res).toEqual(data);
    const { path, init } = callAt(0);
    expect(path).toBe('/api/v1/knowledge/tags/search');
    expect(init?.method ?? 'GET').toBe('GET');
  });

  it('searchTags 拼出 q/category/status/page/page_size 查询参数', async () => {
    mockApi({ items: [], total: 0, page: 2, page_size: 50 });
    await knowledgeClient.searchTags({ q: ' 设定 ', category: 'theme', status: 'all', page: 2, page_size: 50 });
    const { path } = callAt(0);
    expect(path).toContain('q=%E8%AE%BE%E5%AE%9A');
    expect(path).toContain('category=theme');
    expect(path).toContain('status=all');
    expect(path).toContain('page=2');
    expect(path).toContain('page_size=50');
  });

  it('updateTag 调用 PATCH /tags/:id 并只发送给定字段', async () => {
    mockApi(tagSearchItemFixture);
    await knowledgeClient.updateTag(UUID, { status: 'disabled' });
    const { path, init } = callAt(0);
    expect(path).toBe(`/api/v1/knowledge/tags/${UUID}`);
    expect(init?.method).toBe('PATCH');
    expect(JSON.parse(init?.body as string)).toEqual({ status: 'disabled' });
  });

  it('mergeTags 调用 POST /tags/merge 并原样发送 body', async () => {
    mockApi({ from_id: UUID, to_id: '22222222-2222-4222-8222-222222222222', moved_links: 2, dropped_links: 0 });
    await knowledgeClient.mergeTags({ from_id: UUID, to_id: '22222222-2222-4222-8222-222222222222' });
    const { path, init } = callAt(0);
    expect(path).toBe('/api/v1/knowledge/tags/merge');
    expect(init?.method).toBe('POST');
    expect(JSON.parse(init?.body as string)).toEqual({ from_id: UUID, to_id: '22222222-2222-4222-8222-222222222222' });
  });

  it('suggestEntryTags 调用 POST /entries/:id/tags/suggest', async () => {
    mockApi({ items: [], candidates: [], llm_dropped: false, prefilled: [] });
    await knowledgeClient.suggestEntryTags(UUID);
    const { path, init } = callAt(0);
    expect(path).toBe(`/api/v1/knowledge/entries/${UUID}/tags/suggest`);
    expect(init?.method).toBe('POST');
    expect(JSON.parse(init?.body as string)).toEqual({});
  });

  it('suggestEntryTags 传 apply_prefill=true 时 body 带该字段', async () => {
    mockApi({ items: [], candidates: [], llm_dropped: false, prefilled: [] });
    await knowledgeClient.suggestEntryTags(UUID, { apply_prefill: true });
    const { path, init } = callAt(0);
    expect(path).toBe(`/api/v1/knowledge/entries/${UUID}/tags/suggest`);
    expect(JSON.parse(init?.body as string)).toEqual({ apply_prefill: true });
  });

  it('listEntryTagSuggestions 调用 GET /entries/:id/tags/suggestions', async () => {
    mockApi([suggestionFixture]);
    await knowledgeClient.listEntryTagSuggestions(UUID);
    const { path } = callAt(0);
    expect(path).toBe(`/api/v1/knowledge/entries/${UUID}/tags/suggestions`);
  });

  it('listEntryTagSuggestions 带 status 时追加查询参数', async () => {
    mockApi([]);
    await knowledgeClient.listEntryTagSuggestions(UUID, { status: 'accepted' });
    const { path } = callAt(0);
    expect(path).toContain('status=accepted');
  });

  it('decideEntryTagSuggestions 调用 POST /entries/:id/tags/suggestions/decide 并原样发送 body', async () => {
    mockApi({ accepted: 0, ignored: 1, already_decided: [] });
    await knowledgeClient.decideEntryTagSuggestions(UUID, { ids: [UUID], action: 'ignore' });
    const { path, init } = callAt(0);
    expect(path).toBe(`/api/v1/knowledge/entries/${UUID}/tags/suggestions/decide`);
    expect(init?.method).toBe('POST');
    expect(JSON.parse(init?.body as string)).toEqual({ ids: [UUID], action: 'ignore' });
  });

  it('标签搜索响应经 knowledgeTagSearchResponseSchema 解析（非法形状抛错）', async () => {
    const { knowledgeTagSearchResponseSchema } = await import('@storyforge/contracts');
    expect(() => knowledgeTagSearchResponseSchema.parse({ items: [], total: 1 })).toThrow();
    expect(knowledgeTagSearchResponseSchema.safeParse({ items: [], total: 0, page: 1, page_size: 20 }).success).toBe(true);
  });

  // M3c-5 T10：生成前知识注入（端点在 /works/:workId/knowledge 前缀下）
  it('fetchKnowledgeInjection 调用 GET /works/:workId/knowledge/injection 并逗号拼接 entry_ids', async () => {
    mockApi({ refs: [], total_chars: 0, dropped_entry_ids: [] });
    await knowledgeClient.fetchKnowledgeInjection(WORK_ID, [UUID, UUID2]);
    const { path, init } = callAt(0);
    expect(path).toBe(`/api/v1/works/${WORK_ID}/knowledge/injection?entry_ids=${UUID}%2C${UUID2}`);
    expect(init?.method ?? 'GET').toBe('GET');
  });

  it('fetchKnowledgeInjection 响应经 knowledgeInjectionSchema 解析（非法形状抛错）', async () => {
    const { knowledgeInjectionSchema } = await import('@storyforge/contracts');
    expect(() => knowledgeInjectionSchema.parse({ refs: [], total_chars: 'x' })).toThrow();
  });

  it('listLinks 调用 GET /entries/:id/links', async () => {
    mockApi([linkFixture]);
    await knowledgeClient.listLinks(UUID);
    const { path } = callAt(0);
    expect(path).toBe(`/api/v1/knowledge/entries/${UUID}/links`);
  });

  it('createLink 调用 POST /links', async () => {
    mockApi(linkFixture);
    await knowledgeClient.createLink({ source_entry_id: UUID, target_entry_id: UUID });
    const { path, init } = callAt(0);
    expect(path).toBe('/api/v1/knowledge/links');
    expect(init?.method).toBe('POST');
  });

  it('deleteLink 调用 DELETE /links/:id', async () => {
    mockApi({ ok: true });
    await knowledgeClient.deleteLink(UUID);
    const { path, init } = callAt(0);
    expect(path).toBe(`/api/v1/knowledge/links/${UUID}`);
    expect(init?.method).toBe('DELETE');
  });

  it('listRefs 走作品引用前缀 /works/:workId/knowledge/refs', async () => {
    mockApi([summaryFixture]);
    await knowledgeClient.listRefs(UUID);
    const { path } = callAt(0);
    expect(path).toBe(`/api/v1/works/${UUID}/knowledge/refs`);
  });

  it('createRefs 走作品前缀并带 entry_ids', async () => {
    mockApi([summaryFixture]);
    await knowledgeClient.createRefs(UUID, { entry_ids: [UUID] });
    const { path, init } = callAt(0);
    expect(path).toBe(`/api/v1/works/${UUID}/knowledge/refs`);
    expect(init?.method).toBe('POST');
    expect(JSON.parse(init?.body as string)).toEqual({ entry_ids: [UUID] });
  });

  it('removeRef 走作品前缀 DELETE refs/:refId', async () => {
    mockApi({ ok: true });
    await knowledgeClient.removeRef(UUID, UUID);
    const { path, init } = callAt(0);
    expect(path).toBe(`/api/v1/works/${UUID}/knowledge/refs/${UUID}`);
    expect(init?.method).toBe('DELETE');
  });

  it('setRefFlags 走作品前缀 PUT refs/:refId/flags', async () => {
    mockApi({ id: UUID, favorite: true, pinned: false });
    await knowledgeClient.setRefFlags(UUID, UUID, { favorite: true });
    const { path, init } = callAt(0);
    expect(path).toBe(`/api/v1/works/${UUID}/knowledge/refs/${UUID}/flags`);
    expect(init?.method).toBe('PUT');
  });

  it('copyRef 走作品前缀 POST refs/:refId/copy', async () => {
    mockApi(detailFixture);
    await knowledgeClient.copyRef(UUID, UUID, { keep_ref: true });
    const { path, init } = callAt(0);
    expect(path).toBe(`/api/v1/works/${UUID}/knowledge/refs/${UUID}/copy`);
    expect(init?.method).toBe('POST');
  });

  it('listJobs 调用 GET /jobs 并带过滤参数', async () => {
    mockApi({ items: [jobFixture], total: 1, next_cursor: null });
    await knowledgeClient.listJobs({ scope: 'global', kind: 'structure', status: 'queued' });
    const { path } = callAt(0);
    expect(path).toBe('/api/v1/knowledge/jobs?scope=global&kind=structure&status=queued');
  });

  it('getJob 调用 GET /jobs/:jobId', async () => {
    mockApi(jobFixture);
    await knowledgeClient.getJob(UUID);
    const { path } = callAt(0);
    expect(path).toBe(`/api/v1/knowledge/jobs/${UUID}`);
  });

  it('createAgentJob 调用 POST /jobs 并带 kind 与 entry_id（§5.7.2）', async () => {
    mockApi({ job_id: UUID, status: 'queued', agent_id: UUID2, progress: { done: 0, total: 1 } });
    await knowledgeClient.createAgentJob({ kind: 'kb.auto_tag', entry_id: UUID });
    const { path, init } = callAt(0);
    expect(path).toBe('/api/v1/knowledge/jobs');
    expect(init?.method).toBe('POST');
    expect(JSON.parse(init?.body as string)).toEqual({ kind: 'kb.auto_tag', entry_id: UUID });
  });

  it('applyAgentJob 调用 POST /jobs/:jobId/apply 并带 fields / tag_mode（§5.7.5）', async () => {
    mockApi({
      job_id: UUID,
      consume_action: 'accept',
      consumed_at: TS,
      applied: [{ entry_id: UUID, fields: ['tags'] }]
    });
    const res = await knowledgeClient.applyAgentJob(UUID, { fields: ['tags'], tag_mode: 'merge_add' });
    const { path, init } = callAt(0);
    expect(path).toBe(`/api/v1/knowledge/jobs/${UUID}/apply`);
    expect(init?.method).toBe('POST');
    expect(JSON.parse(init?.body as string)).toEqual({ fields: ['tags'], tag_mode: 'merge_add' });
    expect(res.consume_action).toBe('accept');
  });

  it('dismissAgentJob 调用 POST /jobs/:jobId/dismiss 且不带 body（§5.7.5）', async () => {
    mockApi({ job_id: UUID, consume_action: 'dismiss', consumed_at: TS, applied: [] });
    await knowledgeClient.dismissAgentJob(UUID);
    const { path, init } = callAt(0);
    expect(path).toBe(`/api/v1/knowledge/jobs/${UUID}/dismiss`);
    expect(init?.method).toBe('POST');
    expect(init?.body).toBeUndefined();
  });

  it('uploadFiles 用 FormData 调 POST /uploads', async () => {
    fetchMock.mockResolvedValue(new Response(JSON.stringify({ data: { jobs: [], rejected: [] } }), { status: 200, headers: { 'Content-Type': 'application/json' } }));
    const input: KnowledgeUploadInput = { files: [new File(['a'], 'a.md')], scope: 'global', entry_type: 'article', idempotency_key: 'key-1' };
    await knowledgeClient.uploadFiles(input);
    const { url, init } = fetchCallAt(0);
    expect(url).toBe('/api/v1/knowledge/uploads');
    expect(init?.method).toBe('POST');
    expect(init?.body).toBeInstanceOf(FormData);
  });

  it('exportKnowledge 调用 POST /exports', async () => {
    const data: KnowledgeExportResult = { job_id: UUID, status: 'queued', file_name: 'a.md', entry_count: 1 };
    mockApi(data);
    await knowledgeClient.exportKnowledge({ scope: 'global', format: 'markdown' });
    const { path, init } = callAt(0);
    expect(path).toBe('/api/v1/knowledge/exports');
    expect(init?.method).toBe('POST');
    expect(JSON.parse(init?.body as string)).toMatchObject({ scope: 'global', format: 'markdown' });
  });

  it('downloadExport 用 fetch 下载二进制', async () => {
    const blob = new Blob(['content'], { type: 'text/markdown' });
    fetchMock.mockResolvedValue({ ok: true, status: 200, blob: async () => blob } as unknown as Response);
    const res = await knowledgeClient.downloadExport(UUID);
    expect(res).toBeInstanceOf(Blob);
    expect(res).toBe(blob);
    expect(fetchMock).toHaveBeenCalledWith(`/api/v1/knowledge/exports/${UUID}/download`, expect.objectContaining({ credentials: 'include' }));
  });

  it('previewImport 用 FormData 调 POST /imports/preview', async () => {
    fetchMock.mockResolvedValue(new Response(JSON.stringify({ data: { preview_id: UUID, files: [], conflicts: [], summary: { total: 0, duplicate: 0, name_collision: 0, new: 0, failed: 0 } } }), { status: 200, headers: { 'Content-Type': 'application/json' } }));
    const opts: KnowledgeImportPreviewOptions = { scope: 'global' };
    await knowledgeClient.previewImport([new File(['a'], 'a.md')], opts);
    const { url, init } = fetchCallAt(0);
    expect(url).toBe('/api/v1/knowledge/imports/preview');
    expect(init?.method).toBe('POST');
    expect(init?.body).toBeInstanceOf(FormData);
  });

  it('commitImport 调用 POST /imports/commit 并带 Idempotency-Key 头', async () => {
    const data: KnowledgeImportCommitResult = { job_id: UUID, status: 'queued', result: { created: 0, skipped: 0, overwritten: 0 } };
    mockApi(data);
    await knowledgeClient.commitImport({ preview_id: UUID, policy: 'rename' }, 'idem-1');
    const { path, init } = callAt(0);
    expect(path).toBe('/api/v1/knowledge/imports/commit');
    expect(init?.method).toBe('POST');
    expect(init?.headers).toEqual({ 'Idempotency-Key': 'idem-1' });
  });

  it('createBackup 调用 POST /backups', async () => {
    const data: KnowledgeBackupResult = { job_id: UUID, status: 'queued', file_name: 'backup.json.gz', entry_count: 1 };
    mockApi(data);
    await knowledgeClient.createBackup({ scope: 'work', work_id: UUID });
    const { path, init } = callAt(0);
    expect(path).toBe('/api/v1/knowledge/backups');
    expect(init?.method).toBe('POST');
    expect(JSON.parse(init?.body as string)).toEqual({ scope: 'work', work_id: UUID });
  });

  it('downloadBackup 用 fetch 下载 gzip', async () => {
    const blob = new Blob(['gz'], { type: 'application/gzip' });
    fetchMock.mockResolvedValue({ ok: true, status: 200, blob: async () => blob } as unknown as Response);
    const res = await knowledgeClient.downloadBackup(UUID);
    expect(res).toBeInstanceOf(Blob);
    expect(res).toBe(blob);
    expect(fetchMock).toHaveBeenCalledWith(`/api/v1/knowledge/backups/${UUID}/download`, expect.objectContaining({ credentials: 'include' }));
  });

  it('previewRestore 用 FormData 调 POST /backups/restore/preview', async () => {
    fetchMock.mockResolvedValue(new Response(JSON.stringify({ data: { preview_id: UUID, file_name: 'backup.json.gz', uncompressed_bytes: 0, summary: { total: 0, same_content: 0, same_title_diff_content: 0, new: 0 }, conflicts: [] } }), { status: 200, headers: { 'Content-Type': 'application/json' } }));
    await knowledgeClient.previewRestore(new File(['a'], 'backup.json.gz'));
    const { url, init } = fetchCallAt(0);
    expect(url).toBe('/api/v1/knowledge/backups/restore/preview');
    expect(init?.method).toBe('POST');
    expect(init?.body).toBeInstanceOf(FormData);
  });

  it('commitRestore 调用 POST /backups/restore/commit 并带 Idempotency-Key 头', async () => {
    const data: KnowledgeRestoreCommitResult = { job_id: UUID, status: 'queued', result: { succeeded: 1, failed: 0, skipped: 0 } };
    mockApi(data);
    await knowledgeClient.commitRestore({ preview_id: UUID, policy: 'skip' }, 'idem-2');
    const { path, init } = callAt(0);
    expect(path).toBe('/api/v1/knowledge/backups/restore/commit');
    expect(init?.method).toBe('POST');
    expect(init?.headers).toEqual({ 'Idempotency-Key': 'idem-2' });
  });
});

// ───────────────────────────── client：SSE ─────────────────────────────

describe('subscribeJobEvents（SSE）', () => {
  it('创建 EventSource 带 withCredentials 与 after_seq', () => {
    const onEvent = vi.fn();
    knowledgeClient.subscribeJobEvents(UUID, { since: 5, onEvent });
    const inst = MockEventSource.instances[0]!;
    expect(inst).toBeDefined();
    expect(inst.withCredentials).toBe(true);
    expect(inst.url).toBe(`/api/v1/knowledge/jobs/${UUID}/events?after_seq=5`);
  });

  it('注册 6 个具名事件并归一化为 KnowledgeJobEvent 回调', () => {
    const onEvent = vi.fn();
    knowledgeClient.subscribeJobEvents(UUID, { onEvent });
    const inst = MockEventSource.instances[0]!;
    const payload: KnowledgeJobEvent = { seq: 7, type: 'progress', job_id: UUID, progress: { stage: 's1', processed: 1, total: 2, percent: 50 }, at: TS };
    inst.emit('progress', JSON.stringify(payload), '7');
    expect(onEvent).toHaveBeenCalledWith(expect.objectContaining({ seq: 7, type: 'progress', job_id: UUID }));
  });

  it('data 缺 seq 时用帧 id 兜底', () => {
    const onEvent = vi.fn();
    knowledgeClient.subscribeJobEvents(UUID, { onEvent });
    const inst = MockEventSource.instances[0]!;
    inst.emit('succeeded', JSON.stringify({ type: 'succeeded', job_id: UUID, at: TS }), '9');
    expect(onEvent).toHaveBeenCalledWith(expect.objectContaining({ seq: 9, type: 'succeeded' }));
  });

  it('非法 JSON 帧被忽略', () => {
    const onEvent = vi.fn();
    knowledgeClient.subscribeJobEvents(UUID, { onEvent });
    const inst = MockEventSource.instances[0]!;
    inst.emit('progress', 'not-json', '1');
    expect(onEvent).not.toHaveBeenCalled();
  });

  it('返回 close/getState，close 推进到 closed', () => {
    const onStateChange = vi.fn();
    const stream = knowledgeClient.subscribeJobEvents(UUID, { onEvent: vi.fn(), onStateChange });
    const inst = MockEventSource.instances[0]!;
    expect(stream.getState()).toBe('connecting');
    inst.onopen?.();
    expect(stream.getState()).toBe('open');
    stream.close();
    expect(inst.closed).toBe(true);
    expect(stream.getState()).toBe('closed');
    expect(onStateChange).toHaveBeenCalledWith('closed');
  });

  // ── §5.7.2 v1.3.9 帧口径：event: <type> + id: <event_seq> + data 顶层 type/job_id/progress ──

  it('按 event:/id:/data 解析帧：顶层 type/job_id/progress 与 payload/at 原样保留', () => {
    const onEvent = vi.fn();
    knowledgeClient.subscribeJobEvents(UUID, { onEvent });
    const inst = MockEventSource.instances[0]!;
    const progress = { stage: 'kb.auto_tag', processed: 2, total: 4, percent: 50 };
    inst.emit(
      'progress',
      JSON.stringify({ seq: 3, type: 'progress', job_id: UUID, progress, payload: { progress }, at: TS }),
      '3'
    );
    expect(onEvent).toHaveBeenCalledWith({
      seq: 3,
      type: 'progress',
      job_id: UUID,
      progress,
      payload: { progress },
      at: TS
    });
  });

  it('data 顶层缺 type 时回退 event: 行（帧头为准）', () => {
    const onEvent = vi.fn();
    knowledgeClient.subscribeJobEvents(UUID, { onEvent });
    const inst = MockEventSource.instances[0]!;
    inst.emit('running', JSON.stringify({ seq: 2, job_id: UUID, at: TS }), '2');
    expect(onEvent).toHaveBeenCalledWith(expect.objectContaining({ seq: 2, type: 'running', job_id: UUID }));
  });

  it('合法帧序列 queued→running→progress→succeeded 全部投递，终态后关闭且不再回调', () => {
    const onEvent = vi.fn();
    const onStateChange = vi.fn();
    const stream = knowledgeClient.subscribeJobEvents(UUID, { onEvent, onStateChange });
    const inst = MockEventSource.instances[0]!;
    const frames: Array<[string, number, Record<string, unknown>]> = [
      ['queued', 1, { payload: { kind: 'kb.auto_tag' } }],
      ['running', 2, { payload: {} }],
      ['progress', 3, { progress: { stage: 'kb.auto_tag', processed: 1, total: 2, percent: 50 } }],
      ['succeeded', 4, { payload: { result: { suggestions: [{ name: '世界观' }] } } }]
    ];
    for (const [type, seq, extra] of frames) {
      inst.emit(type, JSON.stringify({ seq, type, job_id: UUID, at: TS, ...extra }), String(seq));
    }
    expect(onEvent.mock.calls.map(([event]) => (event as KnowledgeJobEvent).type)).toEqual([
      'queued',
      'running',
      'progress',
      'succeeded'
    ]);
    expect(onEvent.mock.calls.map(([event]) => (event as KnowledgeJobEvent).seq)).toEqual([1, 2, 3, 4]);
    // 终态关闭：不再自动重连，状态推进到 closed
    expect(inst.closed).toBe(true);
    expect(stream.getState()).toBe('closed');
    expect(onStateChange).toHaveBeenCalledWith('closed');

    // 终态后重放帧不再回调（不重复）
    inst.emit('succeeded', JSON.stringify({ seq: 4, type: 'succeeded', job_id: UUID, at: TS }), '4');
    expect(onEvent).toHaveBeenCalledTimes(4);
  });

  it('断线重连重放同一帧按 seq:type 去重（不重复推进）', () => {
    const onEvent = vi.fn();
    knowledgeClient.subscribeJobEvents(UUID, { onEvent });
    const inst = MockEventSource.instances[0]!;
    const frame = JSON.stringify({ seq: 2, type: 'running', job_id: UUID, at: TS });
    inst.emit('running', frame, '2');
    inst.emit('running', frame, '2');
    expect(onEvent).toHaveBeenCalledTimes(1);
  });

  it('未知类型、缺类型（旧 data 帧）与非法 JSON 均忽略', () => {
    const onEvent = vi.fn();
    knowledgeClient.subscribeJobEvents(UUID, { onEvent });
    const inst = MockEventSource.instances[0]!;
    inst.emit('message', JSON.stringify({ seq: 1, job_id: UUID, at: TS }), '1');
    inst.emit('message', JSON.stringify({ event: 'queued', seq: 1, payload: {}, at: TS }), '1');
    inst.emit('unknown', JSON.stringify({ seq: 1, type: 'unknown', job_id: UUID, at: TS }), '1');
    inst.emit('progress', '[1,2,3]', '1');
    expect(onEvent).not.toHaveBeenCalled();
  });

  it('解析器逐帧推进：jobAfterEvent 按 queued→running→progress→终态推进状态与进度', async () => {
    const { jobAfterEvent } = await import('./knowledge-job-view');
    const onEvent = vi.fn();
    knowledgeClient.subscribeJobEvents(UUID, { onEvent });
    const inst = MockEventSource.instances[0]!;
    inst.emit('queued', JSON.stringify({ seq: 1, type: 'queued', job_id: UUID, at: TS }), '1');
    inst.emit('running', JSON.stringify({ seq: 2, type: 'running', job_id: UUID, at: TS }), '2');
    inst.emit(
      'progress',
      JSON.stringify({ seq: 3, type: 'progress', job_id: UUID, progress: { stage: 'go', processed: 1, total: 2, percent: 50 }, at: TS }),
      '3'
    );
    let job: KnowledgeJob = { ...jobFixture, status: 'queued', progress: progressFixture };
    for (const [event] of onEvent.mock.calls) job = jobAfterEvent(job, event as KnowledgeJobEvent);
    expect(job.status).toBe('running');
    expect(job.progress.percent).toBe(50);

    inst.emit('succeeded', JSON.stringify({ seq: 4, type: 'succeeded', job_id: UUID, at: TS }), '4');
    const terminal = onEvent.mock.calls[3]?.[0] as KnowledgeJobEvent;
    job = jobAfterEvent(job, terminal);
    expect(job.status).toBe('succeeded');
  });
});

// ───────────────────────────── state：reducer 事件幂等 ─────────────────────────────

describe('knowledgeReducer 事件幂等', () => {
  it('重复 progress 事件合并（lastSeq 去重）', () => {
    let state = knowledgeInitialState;
    const act: KnowledgeAction = { type: 'JOB_EVENT', event: eventFixture };
    state = knowledgeReducer(state, act);
    expect(state.jobs[UUID]?.lastSeq).toBe(1);
    const before = state;
    state = knowledgeReducer(state, act);
    expect(state.jobs[UUID]?.lastSeq).toBe(1);
    expect(state).toBe(before);
  });

  it('递增事件更新 lastSeq 与进度', () => {
    let state = knowledgeInitialState;
    state = knowledgeReducer(state, { type: 'JOB_EVENT', event: eventFixture });
    state = knowledgeReducer(state, {
      type: 'JOB_EVENT',
      event: { ...eventFixture, seq: 2, progress: { stage: 'done', processed: 2, total: 2, percent: 100 } }
    });
    expect(state.jobs[UUID]?.lastSeq).toBe(2);
    expect(state.jobs[UUID]?.job?.progress?.percent).toBe(100);
  });

  it('succeeded 事件置作业为已完成', () => {
    let state = knowledgeInitialState;
    state = knowledgeReducer(state, { type: 'JOB_EVENT', event: eventFixture });
    state = knowledgeReducer(state, {
      type: 'JOB_EVENT',
      event: { seq: 3, type: 'succeeded', job_id: UUID, payload: { ok: true }, at: TS }
    });
    expect(state.jobs[UUID]?.job?.status).toBe('succeeded');
  });

  it('failed 事件写入错误信息', () => {
    let state = knowledgeInitialState;
    state = knowledgeReducer(state, {
      type: 'JOB_EVENT',
      event: { seq: 4, type: 'failed', job_id: UUID, payload: { code: 'X', message: '失败' }, at: TS }
    });
    expect(state.jobs[UUID]?.error).toBe('失败');
  });
});

// ───────────────────────────── state：缓存键隔离 ─────────────────────────────

describe('knowledgeCacheKey 库/作品隔离', () => {
  it('global 与 work 键不同', () => {
    expect(knowledgeCacheKey({ scope: 'global' })).not.toBe(knowledgeCacheKey({ scope: 'work', workId: UUID }));
  });

  it('不同作品键不同', () => {
    const a = '22222222-2222-4222-8222-222222222222';
    expect(knowledgeCacheKey({ scope: 'work', workId: UUID })).not.toBe(knowledgeCacheKey({ scope: 'work', workId: a }));
  });

  it('keyword/types/tagIds 影响键', () => {
    expect(knowledgeCacheKey({ scope: 'global', keyword: 'a' })).not.toBe(knowledgeCacheKey({ scope: 'global', keyword: 'b' }));
    expect(knowledgeCacheKey({ scope: 'global', types: ['article'] })).not.toBe(knowledgeCacheKey({ scope: 'global', types: ['novel'] }));
  });

  it('键稳定（相同输入相同输出）', () => {
    expect(knowledgeCacheKey({ scope: 'global', keyword: 'a', types: ['article'] }))
      .toBe(knowledgeCacheKey({ scope: 'global', keyword: 'a', types: ['article'] }));
  });
});

// ───────────────────────────── state：乐观回滚 ─────────────────────────────

describe('乐观更新回滚', () => {
  function loaded(): KnowledgeState {
    return knowledgeReducer(knowledgeInitialState, {
      type: 'LIST_LOADED',
      items: [summaryFixture],
      nextCursor: null,
      total: 1,
      cacheKey: 'k'
    });
  }

  it('applyEntryOptimistic 本地改 favorite', () => {
    const s = loaded();
    const { state, snapshot } = applyEntryOptimistic(s, UUID, { favorite: true });
    expect(state.items[0]?.favorite).toBe(true);
    expect(snapshot?.favorite).toBe(false);
  });

  it('revertEntryOptimistic 回滚到快照', () => {
    const s = loaded();
    const { state, snapshot } = applyEntryOptimistic(s, UUID, { favorite: true });
    const reverted = revertEntryOptimistic(state, UUID, snapshot);
    expect(reverted.items[0]?.favorite).toBe(false);
  });

  it('ENTRY_REMOVE 从列表移除', () => {
    const s = loaded();
    const next = knowledgeReducer(s, { type: 'ENTRY_REMOVE', entryId: UUID });
    expect(next.items).toHaveLength(0);
  });

  it('ENTRY_RESTORE 恢复条目到列表', () => {
    const s = loaded();
    const removed = knowledgeReducer(s, { type: 'ENTRY_REMOVE', entryId: UUID });
    const restored = knowledgeReducer(removed, { type: 'ENTRY_RESTORE', entryId: UUID });
    expect(restored.items).toHaveLength(1);
  });
});

// ───────────────────────────── state：错误映射 ─────────────────────────────

describe('knowledgeErrorMessage', () => {
  it('409 优先读 details.current_version', () => {
    const err = new ApiError(409, 'KNOWLEDGE_VERSION_CONFLICT', '版本冲突', { current_version: 3 }, 'req-1');
    expect(knowledgeErrorMessage(err)).toContain('3');
  });

  it('非 ApiError 走通用错误文案', () => {
    expect(knowledgeErrorMessage(new Error('网络错误'))).toBe('网络错误');
  });

  it('普通 ApiError 用 message', () => {
    const err = new ApiError(400, 'BAD', '参数错误', undefined, 'req-2');
    expect(knowledgeErrorMessage(err)).toBe('参数错误');
  });
});

// ───────────────────────────── 兼容别名保留 ─────────────────────────────

describe('旧一代兼容导出（panel/page 依赖）', () => {
  it('保留 12 个旧函数导出', async () => {
    const mod = await import('./knowledge-client');
    const names = [
      'createEntryPreview', 'commitEntry', 'searchEntries', 'getEntry', 'updateEntry',
      'deleteEntry', 'linkEntry', 'extractOutline', 'exportMarkdown',
      'importPreview', 'importMarkdown', 'validateMarkdown'
    ];
    for (const n of names) {
      expect(typeof (mod as unknown as Record<string, unknown>)[n]).toBe('function');
    }
  });
});
