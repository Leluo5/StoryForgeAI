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
  return { author: { id: authorId } } as unknown as import('../../common/http').AuthenticatedRequest;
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
    const ctrl = new RecommendationController(mockService(), mockEventsService(), ds);
    await expect(ctrl.getRecommendations(makeReq(), 'work-x', baseCtx)).rejects.toBeInstanceOf(NotFoundException);
  });

  it('作品存在但 recommend 内部异常 → fail-open 返回空列表 + degraded', async () => {
    const ds = mockDataSource([{ id: 'work1' }]); // 归属校验通过
    const svc = mockService();
    (svc.recommend as ReturnType<typeof vi.fn>).mockRejectedValue(new Error('scoring crash'));
    const ctrl = new RecommendationController(svc, mockEventsService(), ds);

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
    const ctrl = new RecommendationController(svc, mockEventsService(), ds);

    const result = await ctrl.getRecommendations(makeReq(), 'work1', baseCtx);
    expect(result.items).toHaveLength(1);
    expect(result.degraded).toBe(false);
  });

  it('events 上报：返回 recorded/rejected/degraded', async () => {
    const ds = mockDataSource([{ id: 'work1' }]);
    const events = mockEventsService();
    (events.record as ReturnType<typeof vi.fn>).mockResolvedValue({ recorded: 2, rejected: 0, degraded: false });
    const ctrl = new RecommendationController(mockService(), events, ds);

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
    const ctrl = new RecommendationController(mockService(), mockEventsService(), ds);
    await expect(ctrl.reportEvents(makeReq(), 'work-x', { events: [] })).rejects.toBeInstanceOf(NotFoundException);
  });

  it('开关关闭：recommend → 404（D12）', async () => {
    env.RECOMMENDATION_V1 = false;
    const ctrl = new RecommendationController(mockService(), mockEventsService(), mockDataSource([{ id: 'work1' }]));
    await expect(ctrl.getRecommendations(makeReq(), 'work1', baseCtx)).rejects.toBeInstanceOf(NotFoundException);
  });

  it('开关关闭：events → 404（D12）', async () => {
    env.RECOMMENDATION_V1 = false;
    const ctrl = new RecommendationController(mockService(), mockEventsService(), mockDataSource([{ id: 'work1' }]));
    await expect(ctrl.reportEvents(makeReq(), 'work1', { events: [] })).rejects.toBeInstanceOf(NotFoundException);
  });
});
