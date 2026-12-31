import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChatExperienceEvent } from '@storyforge/contracts';
import { chatStream, getPublicWork, listPublicWorks, verifyWorkAccess } from './experience-client';

// D-3=C（规划 §4.2.1 第 2/4 条）：体验域请求统一携带 Cookie（credentials include），
// chat 过渡期兼容 X-Access-Token；本文件在 fetch 边界断言请求面。
const fetchMock = vi.fn();

beforeEach(() => {
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
  fetchMock.mockReset();
});

function jsonResponse(data: unknown): Response {
  return {
    ok: true,
    status: 200,
    json: async () => ({ data })
  } as unknown as Response;
}

describe('experience-client 凭据与令牌口径（D-3=C）', () => {
  it('列表 / 详情 / verify 请求统一携带 credentials include', async () => {
    const workId = crypto.randomUUID();
    fetchMock.mockResolvedValueOnce(jsonResponse({ works: [] }));
    await listPublicWorks();
    fetchMock.mockResolvedValueOnce(jsonResponse({
      id: workId, name: '作品', description: '', icon_url: null, coze_bot_id: null,
      interaction_type: 'chat', system_prompt: null, prologue: null,
      suggested_questions: [], parameters: [], model_name: null, response_format: null,
      requires_access_code: false, created_at: '2026-12-31T00:00:00Z', updated_at: '2026-12-31T00:00:00Z'
    }));
    await getPublicWork(workId);
    fetchMock.mockResolvedValueOnce(jsonResponse({ granted: true, token: 't.1.x' }));
    const verified = await verifyWorkAccess(workId, { access_code: 'SUN-2026' });
    expect(verified.granted).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(3);
    for (const call of fetchMock.mock.calls) {
      expect((call[1] as RequestInit).credentials).toBe('include');
    }
  });

  it('chatStream 携带 Cookie；token 缺省时不拼 X-Access-Token，403 状态码透出', async () => {
    fetchMock.mockResolvedValueOnce({
      ok: false,
      status: 403,
      json: async () => ({ error: { message: '需要验证访问码' } })
    } as unknown as Response);
    const events: ChatExperienceEvent[] = [];
    const status = await chatStream(
      'w1',
      { user_id: 'visitor_x', conversation_id: null, message: '你好' },
      null,
      (event) => events.push(event)
    );
    const init = fetchMock.mock.calls[0]?.[1] as (RequestInit & { headers: Record<string, string> }) | undefined;
    expect(init).toBeDefined();
    expect(init?.credentials).toBe('include');
    expect(init?.headers['x-access-token']).toBeUndefined();
    expect(status).toBe(403);
    expect(events).toEqual([{ type: 'error', message: '需要验证访问码' }]);
  });

  it('chatStream 过渡期携带 X-Access-Token 并把 SSE 帧解析为事件序列', async () => {
    const frames =
      'event: delta\ndata: {"content":"你好"}\n\n' +
      'event: delta\ndata: {"content":"，访客"}\n\n' +
      'event: done\ndata: {"conversation_id":"conv-1"}\n\n';
    const chunk = new TextEncoder().encode(frames);
    let reads = 0;
    fetchMock.mockResolvedValueOnce({
      ok: true,
      status: 200,
      body: {
        getReader: () => ({
          read: async () => (reads++ === 0 ? { done: false, value: chunk } : { done: true, value: undefined })
        })
      }
    } as unknown as Response);
    const events: ChatExperienceEvent[] = [];
    const status = await chatStream(
      'w1',
      { user_id: 'visitor_x', conversation_id: null, message: '你好' },
      't.1.x',
      (event) => events.push(event)
    );
    const init = fetchMock.mock.calls[0]?.[1] as (RequestInit & { headers: Record<string, string> }) | undefined;
    expect(init).toBeDefined();
    expect(init?.headers['x-access-token']).toBe('t.1.x');
    expect(status).toBe(200);
    expect(events).toEqual([
      { type: 'delta', content: '你好' },
      { type: 'delta', content: '，访客' },
      { type: 'done', conversation_id: 'conv-1' }
    ]);
  });
});
