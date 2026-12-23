// M-Rec-1 T05 · recommendation-client 单测（URL / 方法 / CSRF / schema 解析 / 错误透传）
import { describe, expect, it, vi } from 'vitest';

// 用 vi.mock 替换 apiRequest（与 knowledge-client.test.ts 同构），避免直接 mock fetch 的 Response 类型漂移
const { apiRequestMock } = vi.hoisted(() => ({ apiRequestMock: vi.fn() }));
vi.mock('../../api/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../api/client')>();
  return { ...actual, apiRequest: apiRequestMock };
});

import { fetchRecommend, reportEvents } from './recommendation-client';
import { RECOMMEND_SURFACES, recommendContextSchema } from '@storyforge/contracts';

const baseContext = {
  text_window: '光标前的文字',
  scene_character_ids: ['11111111-1111-4111-8111-111111111111'],
  surface: 'editor' as const,
  limit: 8,
  req_id: 'r1'
};

describe('fetchRecommend', () => {
  it('POST /works/:workId/recommend 携带契约化 context', async () => {
    apiRequestMock.mockResolvedValue({
      req_id: 'r1',
      items: [],
      pool_size: 0,
      degraded: false,
      reasons: [],
      empty_reason: 'no_hint'
    });
    await fetchRecommend('work-abc', baseContext);
    const call = apiRequestMock.mock.calls[0]!;
    expect(call[0]).toBe('/api/v1/works/work-abc/recommend');
    const init = call[2];
    expect(init.method).toBe('POST');
    expect(JSON.parse(init.body)).toMatchObject({ text_window: '光标前的文字', surface: 'editor' });
  });

  it('解析 RecommendResponse（契约 schema 校验通过）', async () => {
    apiRequestMock.mockResolvedValue({
      req_id: 'r1',
      items: [{
        id: '22222222-2222-4222-8222-222222222222',
        kind: 'entry',
        type: '设定',
        title: '魔法体系',
        preview: '预览',
        score: 0.8,
        reason: '相关',
        reason_detail: { primary: '主理由', signals: [{ key: 'tag', label: '标签命中' }] },
        actions: ['cite', 'open'],
        in_generation: false,
downranked: false
      }],
      pool_size: 1,
      degraded: false,
      reasons: [],
      empty_reason: null
    });
    const result = await fetchRecommend('work-abc', baseContext);
    expect(result.items).toHaveLength(1);
    expect(result.items[0]!.title).toBe('魔法体系');
    expect(result.items[0]!.reason_detail.signals[0]!.key).toBe('tag');
  });

  it('apiRequest 抛错时原样透传（fail-open 由上层处理）', async () => {
    apiRequestMock.mockRejectedValue(new Error('网络断开'));
    await expect(fetchRecommend('work-abc', baseContext)).rejects.toThrow('网络断开');
  });

  it('surface 契约校验：每个契约 surface 原样透传且请求体可被契约解析', async () => {
    apiRequestMock.mockResolvedValue({
      req_id: 'r1',
      items: [],
      pool_size: 0,
      degraded: false,
      reasons: [],
      empty_reason: 'no_hint'
    });
    for (const [index, surface] of RECOMMEND_SURFACES.entries()) {
      await fetchRecommend('work-abc', { ...baseContext, surface });
      const body = JSON.parse(apiRequestMock.mock.calls[index]![2].body) as Record<string, unknown>;
      expect(body.surface).toBe(surface);
      // 前端请求体必须始终是契约可解析的形状（越界 surface 无法通过 schema）
      expect(recommendContextSchema.safeParse(body).success).toBe(true);
    }
  });
});

describe('reportEvents', () => {
  it('POST /works/:workId/recommend/events 上报事件数组', async () => {
    apiRequestMock.mockResolvedValue({ recorded: 2, rejected: 0, degraded: false });
    const result = await reportEvents('work-abc', [
      { type: 'impress', entry_id: '22222222-2222-4222-8222-222222222222', position: 0 },
      { type: 'cite', entry_id: '33333333-3333-4333-8333-333333333333' }
    ]);
    const call = apiRequestMock.mock.calls[0]!;
    expect(call[0]).toBe('/api/v1/works/work-abc/recommend/events');
    expect(JSON.parse(call[2].body).events).toHaveLength(2);
    expect(result.recorded).toBe(2);
  });

  it('事件上报失败时向上抛（D10 可丢，由面板静默 catch）', async () => {
    apiRequestMock.mockRejectedValue(new Error('离线'));
    await expect(reportEvents('work-abc', [
      { type: 'dismiss', entry_id: '22222222-2222-4222-8222-222222222222' }
    ])).rejects.toThrow('离线');
  });
});
