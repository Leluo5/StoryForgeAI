import { beforeEach, describe, expect, it, vi } from 'vitest';
import { plotAnchorLifecycleClient } from './plot-anchor-lifecycle-client';

const workId = '11111111-1111-4111-8111-111111111111';
const anchorId = '22222222-2222-4222-8222-222222222222';
const chapterId = '33333333-3333-4333-8333-333333333333';
const nodeId = '44444444-4444-4444-8444-444444444444';
const pid = '55555555-5555-4555-8555-555555555555';
const now = new Date().toISOString();

interface Captured { url: string; method: string; body?: unknown }
const calls: Captured[] = [];

const anchor = {
  id: anchorId,
  work_id: workId,
  node_id: nodeId,
  node_title: '夜访',
  chapter_id: chapterId,
  chapter_title: '第一章',
  chapter_version: 2,
  paragraph_pid: pid,
  excerpt: '雨夜',
  status: 'invalid',
  invalid_reason: 'paragraph_missing',
  source: 'manual',
  invalidated_at: now,
  last_verified_at: now,
  verified_chapter_version: 2,
  created_at: now
};

const event = {
  id: '66666666-6666-4666-8666-666666666666',
  anchor_id: anchorId,
  work_id: workId,
  action: 'rebind',
  from_pid: 'p1',
  to_pid: pid,
  chapter_id: chapterId,
  chapter_version: 2,
  reason: 'manual',
  actor_id: '77777777-7777-4777-8777-777777777777',
  created_at: now
};

function respond(data: unknown, status = 200): Promise<Response> {
  return Promise.resolve(new Response(JSON.stringify({ data, request_id: 'req-1' }), {
    status,
    headers: { 'Content-Type': 'application/json' }
  }));
}

beforeEach(() => {
  calls.length = 0;
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit = {}) => {
    calls.push({
      url,
      method: (init.method ?? 'GET').toUpperCase(),
      body: init.body ? JSON.parse(String(init.body)) : undefined
    });
    if (url.includes('/rebind')) return respond({ anchor, event });
    if (url.includes('/detach')) return respond({ anchor: { ...anchor, invalid_reason: 'manual_detach' }, event: { ...event, action: 'detach', to_pid: null, reason: 'manual_detach' } });
    if (url.includes('/batch-rebind')) return respond({ updated: 1, skipped: 0, anchor_ids: [anchorId] });
    return respond({ anchors: [anchor] });
  }));
});

describe('plotAnchorLifecycleClient', () => {
  it('列表拼接 status / chapterId 查询并解析', async () => {
    const result = await plotAnchorLifecycleClient.list(workId, { status: 'invalid', chapterId });
    expect(result.anchors).toHaveLength(1);
    expect(result.anchors[0]!.invalid_reason).toBe('paragraph_missing');
    expect(calls[0]!.url).toBe(`/api/v1/works/${workId}/plot-anchors?status=invalid&chapterId=${chapterId}`);
  });

  it('重挂带 chapter_id / pid，解除无正文修改', async () => {
    const rebound = await plotAnchorLifecycleClient.rebind(workId, anchorId, {
      chapter_id: chapterId,
      paragraph_pid: pid,
      excerpt: '雨夜'
    });
    expect(rebound.event.action).toBe('rebind');
    expect(calls[0]).toMatchObject({
      url: `/api/v1/works/${workId}/plot-anchors/${anchorId}/rebind`,
      method: 'POST',
      body: { chapter_id: chapterId, paragraph_pid: pid, excerpt: '雨夜' }
    });

    const detached = await plotAnchorLifecycleClient.detach(workId, anchorId);
    expect(detached.anchor.invalid_reason).toBe('manual_detach');
    expect(calls[1]).toMatchObject({
      url: `/api/v1/works/${workId}/plot-anchors/${anchorId}/detach`,
      method: 'POST'
    });
  });

  it('批量重挂解析 updated / skipped', async () => {
    const result = await plotAnchorLifecycleClient.batch(workId, {
      action: 'rebind',
      anchor_ids: [anchorId],
      paragraph_pid: pid
    });
    expect(result).toEqual({ updated: 1, skipped: 0, anchor_ids: [anchorId] });
  });
});
