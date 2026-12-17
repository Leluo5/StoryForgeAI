// M-Rec-1 T07 · recommendation.controller 单测
// 覆盖：跨作品 404、recommend 内部异常 fail-open（空列表+degraded）、events 上报返回
import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import { NotFoundException } from '@nestjs/common';
import { RecommendationController, clearRateLimit } from './recommendation.controller';
import type { RecommendationService } from './recommendation.service';
import type { RecommendationEventsService } from './recommendation-events.service';
import type { DataSource } from 'typeorm';
import { env } from '../../config/env';

function makeReq(authorId = 'author1') {
  return {
    author: { id: authorId },
    requestId: 'req-test'
  } as unknown as import('../../common/http').AuthenticatedRequest;
}

function mockService() {
  return {
    recommend: vi.fn()
  } as unknown as RecommendationService;
}

function mockEventsService() {
  return {
    record: vi.fn()
  } as unknown as RecommendationEventsService;
}

function mockDataSource(rows: unknown[] = []) {
  return {
    query: vi.fn().mockResolvedValue(rows)
  } as unknown as DataSource;
}

// W20 T03：负反馈服务在控制器单测中只验证委托与响应包装，具体规则由服务测试覆盖
function mockFeedbackService() {
  return {
    submit: vi.fn(),
    revoke: vi.fn(),
    reset: vi.fn(),
    loadAdjustments: vi.fn()
  } as unknown as import('./recommendation-feedback.service').RecommendationFeedbackService;
}

const baseCtx = {
  chapter_id: undefined,
  text_window: '主角御剑飞行',
  scene_character_ids: [],
  scene_character_names: [],
  work_tags: ['玄幻'],
  chapter_tags: [],
  recent_ref_ids: [],
  exclude_ids: [],
  surface: 'editor' as const,
  limit: 8,
  req_id: 'req-1'
};

describe('RecommendationController', () => {
  const originalSwitch = env.RECOMMENDATION_V1;
  beforeEach(() => {
    clearRateLimit();
    env.RECOMMENDATION_V1 = true;
  });
  afterEach(() => {
    clearRateLimit();
    env.RECOMMENDATION_V1 = originalSwitch;
  });

  it('跨作品：作品不属于当前作者 → 404（NotFound）', async () => {
    const ds = mockDataSource([]); // 作品归属查询返回空
    const ctrl = new RecommendationController(mockService(), mockEventsService(), ds, mockFeedbackService());
    await expect(ctrl.getRecommendations(makeReq(), 'work-x', baseCtx)).rejects.toBeInstanceOf(NotFoundException);
  });

  it('作品存在但 recommend 内部异常 → fail-open 返回空列表 + degraded', async () => {
    const ds = mockDataSource([{ id: 'work1' }]); // 归属校验通过
    const svc = mockService();
    (svc.recommend as ReturnType<typeof vi.fn>).mockRejectedValue(new Error('scoring crash'));
    const ctrl = new RecommendationController(svc, mockEventsService(), ds, mockFeedbackService());

    const result = await ctrl.getRecommendations(makeReq(), 'work1', baseCtx);
    expect(result.items).toEqual([]);
    expect(result.pool_size).toBe(0);
    expect(result.degraded).toBe(true);
    expect(result.reasons).toContain('one_hop_failed');
    expect(result.req_id).toBe('req-1');
  });

  it('正常：recommend 成功返回服务结果', async () => {
    const ds = mockDataSource([{ id: 'work1' }]);
    const svc = mockService();
    (svc.recommend as ReturnType<typeof vi.fn>).mockResolvedValue({
      req_id: 'req-1',
      items: [{ id: 'e1' }],
      pool_size: 1,
      degraded: false,
      reasons: [],
      empty_reason: null
    });
    const ctrl = new RecommendationController(svc, mockEventsService(), ds, mockFeedbackService());

    const result = await ctrl.getRecommendations(makeReq(), 'work1', baseCtx);
    expect(result.items).toHaveLength(1);
    expect(result.degraded).toBe(false);
  });

  it('events 上报：返回 recorded/rejected/degraded', async () => {
    const ds = mockDataSource([{ id: 'work1' }]);
    const events = mockEventsService();
    (events.record as ReturnType<typeof vi.fn>).mockResolvedValue({ recorded: 2, rejected: 0, degraded: false });
    const ctrl = new RecommendationController(mockService(), events, ds, mockFeedbackService());

    const result = await ctrl.reportEvents(makeReq(), 'work1', {
      events: [
        { type: 'impress', entry_id: 'e1', position: 0 },
        { type: 'cite', entry_id: 'e2' }
      ]
    });
    expect(result.recorded).toBe(2);
    expect(result.rejected).toBe(0);
    expect(result.degraded).toBe(false);
  });

  it('events 跨作品 → 404', async () => {
    const ds = mockDataSource([]);
    const ctrl = new RecommendationController(mockService(), mockEventsService(), ds, mockFeedbackService());
    await expect(ctrl.reportEvents(makeReq(), 'work-x', { events: [] })).rejects.toBeInstanceOf(NotFoundException);
  });

  it('开关关闭：recommend → 404（D12）', async () => {
    env.RECOMMENDATION_V1 = false;
    const ctrl = new RecommendationController(mockService(), mockEventsService(), mockDataSource([{ id: 'work1' }]), mockFeedbackService());
    await expect(ctrl.getRecommendations(makeReq(), 'work1', baseCtx)).rejects.toBeInstanceOf(NotFoundException);
  });

  it('开关关闭：events → 404（D12）', async () => {
    env.RECOMMENDATION_V1 = false;
    const ctrl = new RecommendationController(mockService(), mockEventsService(), mockDataSource([{ id: 'work1' }]), mockFeedbackService());
    await expect(ctrl.reportEvents(makeReq(), 'work1', { events: [] })).rejects.toBeInstanceOf(NotFoundException);
  });

  // W20 T03 负反馈三端点：委托服务并把结果包进 ok(request, data)
  it('POST feedback：委托 submit 并返回 ok 信封', async () => {
    const fb = mockFeedbackService();
    (fb.submit as ReturnType<typeof vi.fn>).mockResolvedValue({
      entry_id: 'e1',
      entry_type: 'setting',
      reason: 'not_interested',
      weight: 0.3,
      cooldown_until: null,
      degraded: false
    });
    const ctrl = new RecommendationController(mockService(), mockEventsService(), mockDataSource(), fb);

    const res = await ctrl.submitFeedback(makeReq('a1'), 'work1', 'e1', { reason: 'not_interested' });
    expect(fb.submit).toHaveBeenCalledWith('a1', 'work1', 'e1', 'not_interested');
    expect(res.data.weight).toBe(0.3);
    expect(res.data.degraded).toBe(false);
    expect(res.request_id).toBeTruthy();
  });

  it('DELETE feedback：委托 revoke 并返回 ok 信封', async () => {
    const fb = mockFeedbackService();
    (fb.revoke as ReturnType<typeof vi.fn>).mockResolvedValue({
      entry_id: 'e1',
      entry_type: 'setting',
      reason: 'irrelevant',
      weight: 1,
      cooldown_until: null,
      degraded: false
    });
    const ctrl = new RecommendationController(mockService(), mockEventsService(), mockDataSource(), fb);

    const res = await ctrl.revokeFeedback(makeReq('a1'), 'work1', 'e1');
    expect(fb.revoke).toHaveBeenCalledWith('a1', 'work1', 'e1');
    expect(res.data.weight).toBe(1);
  });

  it('POST feedback/reset：委托 reset 返回 removed', async () => {
    const fb = mockFeedbackService();
    (fb.reset as ReturnType<typeof vi.fn>).mockResolvedValue({ removed: 3 });
    const ctrl = new RecommendationController(mockService(), mockEventsService(), mockDataSource(), fb);

    const res = await ctrl.resetFeedback(makeReq('a1'), 'work1');
    expect(fb.reset).toHaveBeenCalledWith('a1', 'work1');
    expect(res.data).toEqual({ removed: 3 });
  });

  it('开关关闭：feedback 三端点均 404（D12）', async () => {
    env.RECOMMENDATION_V1 = false;
    const fb = mockFeedbackService();
    const ctrl = new RecommendationController(mockService(), mockEventsService(), mockDataSource(), fb);

    await expect(ctrl.submitFeedback(makeReq(), 'work1', 'e1', { reason: 'irrelevant' })).rejects.toBeInstanceOf(NotFoundException);
    await expect(ctrl.revokeFeedback(makeReq(), 'work1', 'e1')).rejects.toBeInstanceOf(NotFoundException);
    await expect(ctrl.resetFeedback(makeReq(), 'work1')).rejects.toBeInstanceOf(NotFoundException);
    expect(fb.submit).not.toHaveBeenCalled();
  });
});
