import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  resetRecommendFeedback,
  revokeRecommendFeedback,
  submitRecommendFeedback
} from './recommendation-feedback-client';

const WORK = '11111111-1111-4111-8111-111111111111';
const ENTRY = '22222222-2222-4222-8222-222222222222';

function respond(body: unknown): void {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify({ request_id: 'req-1', data: body }), {
    status: 200, headers: { 'Content-Type': 'application/json' }
  })));
}

afterEach(() => { vi.unstubAllGlobals(); });

describe('W20 推荐负反馈客户端', () => {
  it('三档反馈提交到 recommendations/:entryId/feedback', async () => {
    respond({
      entry_id: ENTRY, entry_type: 'article', reason: 'not_interested',
      weight: 0.3, cooldown_until: null, degraded: false
    });
    const result = await submitRecommendFeedback(WORK, ENTRY, 'not_interested');
    expect(result.weight).toBe(0.3);
    const [url, init] = (fetch as unknown as ReturnType<typeof vi.fn>).mock.calls[0] as [string, RequestInit];
    expect(url).toBe(`/api/v1/works/${WORK}/recommendations/${ENTRY}/feedback`);
    expect(init.method).toBe('POST');
    expect(JSON.parse(String(init.body))).toEqual({ reason: 'not_interested' });
  });

  it('撤销用 DELETE；恢复默认偏好走 feedback/reset', async () => {
    respond({ entry_id: ENTRY, entry_type: 'article', reason: 'irrelevant', weight: 1, cooldown_until: null, degraded: false });
    await revokeRecommendFeedback(WORK, ENTRY);
    let [url, init] = (fetch as unknown as ReturnType<typeof vi.fn>).mock.calls[0] as [string, RequestInit];
    expect(url).toBe(`/api/v1/works/${WORK}/recommendations/${ENTRY}/feedback`);
    expect(init.method).toBe('DELETE');

    respond({ removed: 3 });
    const reset = await resetRecommendFeedback(WORK);
    expect(reset.removed).toBe(3);
    [url, init] = (fetch as unknown as ReturnType<typeof vi.fn>).mock.calls[0] as [string, RequestInit];
    expect(url).toBe(`/api/v1/works/${WORK}/recommendations/feedback/reset`);
    expect(init.method).toBe('POST');
  });
});
