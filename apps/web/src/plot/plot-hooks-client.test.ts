import { beforeEach, describe, expect, it, vi } from 'vitest';
import { plotHooksClient } from './plot-hooks-client';

const workId = '11111111-1111-4111-8111-111111111111';
const chapterId = '22222222-2222-4222-8222-222222222222';
const hookId = '33333333-3333-4333-8333-333333333333';

interface Captured { url: string; method: string; body?: unknown }

const calls: Captured[] = [];

const hook = {
  id: hookId, chapter_id: chapterId, slot: 1, hook_type: 'info_gap', strength: 2,
  status: 'planned', payoff_chapter_id: null, note: '埋下身世线索',
  created_at: new Date().toISOString(), updated_at: new Date().toISOString()
};

function respond(data: unknown, status = 200): Promise<Response> {
  return Promise.resolve(new Response(JSON.stringify({ data, request_id: 'req-1' }), {
    status,
    headers: { 'Content-Type': 'application/json' }
  }));
}

const fetchMock = vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}): Promise<Response> => {
  const url = String(input);
  calls.push({ url, method: init.method ?? 'GET', body: init.body ? JSON.parse(String(init.body)) : undefined });
  if (url.includes('/checkup')) {
    return respond({
      issues: [],
      summary: { total: 0, errors: 0, warnings: 0, infos: 0 }
    });
  }
  if (init.method === 'POST') return respond({ hook }, 201);
  if (init.method === 'PATCH') return respond({ hook: { ...hook, status: 'planted' } });
  if (init.method === 'DELETE') return respond({ deleted: true });
  if (url.includes(`/chapters/${chapterId}/hooks`)) return respond({ hooks: [hook] });
  return respond({ hooks: [hook] });
});

describe('plotHooksClient', () => {
  beforeEach(() => {
    calls.length = 0;
    vi.stubGlobal('fetch', fetchMock);
    fetchMock.mockClear();
  });

  it('lists chapter hooks and parses wrapped shape', async () => {
    const result = await plotHooksClient.listChapterHooks(workId, chapterId);
    expect(result.hooks).toHaveLength(1);
    expect(result.hooks[0]?.id).toBe(hookId);
    expect(calls[0]).toEqual({
      url: `/api/v1/works/${workId}/chapters/${chapterId}/hooks`,
      method: 'GET'
    });
  });

  it('creates a hook with POST and sends parsed body', async () => {
    const result = await plotHooksClient.createChapterHook(workId, chapterId, {
      hook_type: 'info_gap', strength: 2, note: '埋下身世线索'
    });
    expect(result.hook.id).toBe(hookId);
    expect(calls[0]).toEqual({
      url: `/api/v1/works/${workId}/chapters/${chapterId}/hooks`,
      method: 'POST',
      body: { hook_type: 'info_gap', strength: 2, note: '埋下身世线索' }
    });
  });

  it('patches a hook with PATCH (status transition + confirm)', async () => {
    const result = await plotHooksClient.patchChapterHook(workId, chapterId, hookId, {
      status: 'planted'
    });
    expect(result.hook.status).toBe('planted');
    expect(calls[0]).toEqual({
      url: `/api/v1/works/${workId}/chapters/${chapterId}/hooks/${hookId}`,
      method: 'PATCH',
      body: { status: 'planted' }
    });
  });

  it('deletes a hook with DELETE', async () => {
    const result = await plotHooksClient.deleteChapterHook(workId, chapterId, hookId);
    expect(result.deleted).toBe(true);
    expect(calls[0]).toEqual({
      url: `/api/v1/works/${workId}/chapters/${chapterId}/hooks/${hookId}`,
      method: 'DELETE'
    });
  });

  it('lists work hooks with query filters', async () => {
    await plotHooksClient.listWorkHooks(workId, { status: 'planned', strength: 2 });
    expect(calls[0]?.url).toBe(`/api/v1/works/${workId}/hooks?status=planned&strength=2`);
  });

  it('lists work hooks without query string when empty', async () => {
    await plotHooksClient.listWorkHooks(workId);
    expect(calls[0]?.url).toBe(`/api/v1/works/${workId}/hooks`);
  });

  it('runs checkup and parses response', async () => {
    const result = await plotHooksClient.checkupWorkHooks(workId);
    expect(result.summary.total).toBe(0);
    expect(calls[0]?.url).toBe(`/api/v1/works/${workId}/hooks/checkup`);
  });
});
