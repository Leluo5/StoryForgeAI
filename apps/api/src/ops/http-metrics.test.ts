import type { NextFunction, Request, Response } from 'express';
import { describe, expect, it, vi, type Mock } from 'vitest';
import {
  HTTP_DURATION_BUCKETS_S,
  HttpMetricsRegistry,
  UNMATCHED_ROUTE,
  createHttpMetricsMiddleware,
  isCountOnly,
  resolveRoutePattern,
  type HttpMetricsSnapshot,
  type HttpObservation
} from './http-metrics';

// R-1 · 进程内 HTTP 指标：累计桶、响应 finish 时记录、探针 / SSE 只计数、未匹配路由归类

function bucketIndex(bound: number): number {
  const index = HTTP_DURATION_BUCKETS_S.indexOf(bound);
  if (index < 0) throw new Error(`未登记的桶边界 ${bound}`);
  return index;
}

describe('HttpMetricsRegistry', () => {
  const base: HttpObservation = {
    method: 'GET',
    route: '/api/v1/works/:workId/chapters',
    status: 200,
    durationSeconds: 0.1
  };

  it('请求计数按 method / route / status 累计，直方图按 method / route 累计（累计桶）', () => {
    const registry = new HttpMetricsRegistry();
    registry.observe(base);
    registry.observe({ ...base, durationSeconds: 0.02 });
    registry.observe({ ...base, status: 404, durationSeconds: 0.3 });
    registry.observe({ ...base, method: 'POST', status: 201, durationSeconds: 0.5 });

    const snapshot = registry.snapshot();
    expect(snapshot.requests).toEqual([
      { method: 'GET', route: '/api/v1/works/:workId/chapters', status: 200, count: 2 },
      { method: 'GET', route: '/api/v1/works/:workId/chapters', status: 404, count: 1 },
      { method: 'POST', route: '/api/v1/works/:workId/chapters', status: 201, count: 1 }
    ]);
    expect(snapshot.durations.map((entry) => entry.method)).toEqual(['GET', 'POST']);
    // 0.02 ≤ 0.025；0.1 ≤ 0.1；0.3 ≤ 0.4 —— 落入的桶及其后所有桶各加一
    expect(snapshot.durations.map((entry) => entry.buckets)).toEqual([
      [0, 1, 1, 2, 2, 3, 3, 3, 3, 3, 3],
      [0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 1]
    ]);
    expect(snapshot.durations[0]?.count).toBe(3);
    expect(snapshot.durations[0]?.sum).toBeCloseTo(0.42, 10);
  });

  it('桶边界覆盖灰度放量计划 §五 阈值：0.8 / 1.5 / 3 的样本计入对应桶', () => {
    const registry = new HttpMetricsRegistry();
    for (const seconds of [0.8, 1.5, 3]) {
      registry.observe({ method: 'GET', route: 'r', status: 200, durationSeconds: seconds });
    }
    const buckets = registry.snapshot().durations[0]?.buckets ?? [];
    expect(buckets[bucketIndex(0.4)]).toBe(0);
    expect(buckets[bucketIndex(0.8)]).toBe(1);
    expect(buckets[bucketIndex(1.5)]).toBe(2);
    expect(buckets[bucketIndex(3)]).toBe(3);
  });

  it('countOnly 的请求只计数不入直方图', () => {
    const registry = new HttpMetricsRegistry();
    registry.observe({ ...base, route: '/api/v1/health/ready', countOnly: true, durationSeconds: 60 });
    const snapshot = registry.snapshot();
    expect(snapshot.requests).toEqual([{ method: 'GET', route: '/api/v1/health/ready', status: 200, count: 1 }]);
    expect(snapshot.durations).toEqual([]);
  });

  it('snapshot 按键排序且返回副本，改动副本不影响后续累计', () => {
    const registry = new HttpMetricsRegistry();
    registry.observe({ ...base, method: 'POST' });
    registry.observe({ ...base, method: 'GET' });
    registry.snapshot().durations[0]?.buckets.splice(0);

    registry.observe({ ...base, method: 'GET', durationSeconds: 0.05 });
    const snapshot = registry.snapshot();
    // GET 两条：0.1（落在 le=0.1 桶）与 0.05（落在 le=0.05 桶）——副本被清空不影响累计
    expect(snapshot.durations.map((entry) => entry.method)).toEqual(['GET', 'POST']);
    expect(snapshot.durations[0]?.buckets).toEqual([0, 0, 1, 2, 2, 2, 2, 2, 2, 2, 2]);
    expect(snapshot.durations[0]?.count).toBe(2);
  });
});

interface Harness {
  next: Mock;
  snapshot: () => HttpMetricsSnapshot;
  finish: () => void;
}

function createHarness(options: { route?: unknown; baseUrl?: string; status?: number; contentType?: string; method?: string } = {}): Harness {
  const finishListeners: Array<() => void> = [];
  const request = {
    method: options.method ?? 'GET',
    route: 'route' in options ? { path: options.route } : undefined,
    baseUrl: options.baseUrl ?? ''
  };
  const headers = new Map<string, string>();
  if (options.contentType !== undefined) headers.set('content-type', options.contentType);
  const response = {
    statusCode: options.status ?? 200,
    on(event: string, listener: () => void) {
      if (event === 'finish') finishListeners.push(listener);
      return response;
    },
    getHeader(name: string) {
      return headers.get(name.toLowerCase());
    }
  };
  const registry = new HttpMetricsRegistry();
  const next = vi.fn();
  createHttpMetricsMiddleware(registry)(
    request as unknown as Request,
    response as unknown as Response,
    next as unknown as NextFunction
  );
  return {
    next,
    snapshot: () => registry.snapshot(),
    finish: () => {
      for (const listener of finishListeners) listener();
    }
  };
}

describe('createHttpMetricsMiddleware', () => {
  it('立即放行；finish 前不记录，finish 后按路由模式 + 状态码 + 耗时记录', () => {
    const harness = createHarness({ method: 'POST', route: '/works/:workId/chapters', baseUrl: '/api/v1', status: 201 });
    expect(harness.next).toHaveBeenCalledTimes(1);
    expect(harness.snapshot().requests).toEqual([]);

    harness.finish();
    const snapshot = harness.snapshot();
    expect(snapshot.requests).toEqual([
      { method: 'POST', route: '/api/v1/works/:workId/chapters', status: 201, count: 1 }
    ]);
    expect(snapshot.durations).toHaveLength(1);
    expect(snapshot.durations[0]?.count).toBe(1);
    expect(snapshot.durations[0]?.sum).toBeGreaterThanOrEqual(0);
  });

  it('SSE 响应只计数不入直方图（连接时长会污染读 P95）', () => {
    const harness = createHarness({
      route: '/api/v1/ai/tasks/:taskId/events',
      contentType: 'Text/Event-Stream; charset=utf-8'
    });
    harness.finish();
    const snapshot = harness.snapshot();
    expect(snapshot.requests).toHaveLength(1);
    expect(snapshot.durations).toEqual([]);
  });

  it('就绪探针与指标端点自身只计数', () => {
    for (const route of ['/api/v1/health/ready', '/api/v1/ops/metrics', '/api/v1/ops/metrics/prometheus']) {
      const harness = createHarness({ route });
      harness.finish();
      expect(harness.snapshot().requests).toHaveLength(1);
      expect(harness.snapshot().durations).toEqual([]);
    }
  });

  it('未匹配路由（404）归为 unmatched，仍计入直方图', () => {
    const harness = createHarness({ status: 404 });
    harness.finish();
    const snapshot = harness.snapshot();
    expect(snapshot.requests).toEqual([{ method: 'GET', route: UNMATCHED_ROUTE, status: 404, count: 1 }]);
    expect(snapshot.durations.map((entry) => entry.route)).toEqual([UNMATCHED_ROUTE]);
  });
});

describe('resolveRoutePattern / isCountOnly', () => {
  it('取 req.route.path，前置 baseUrl；数组取首项；缺失或异常归为 unmatched', () => {
    expect(resolveRoutePattern({ route: { path: '/works/:workId' }, baseUrl: '/api/v1' } as unknown as Request)).toBe(
      '/api/v1/works/:workId'
    );
    expect(resolveRoutePattern({ route: { path: ['/a', '/b'] }, baseUrl: '' } as unknown as Request)).toBe('/a');
    expect(resolveRoutePattern({ route: undefined, baseUrl: '/api/v1' } as unknown as Request)).toBe(UNMATCHED_ROUTE);
    expect(resolveRoutePattern({ route: { path: '' }, baseUrl: '' } as unknown as Request)).toBe(UNMATCHED_ROUTE);
    expect(resolveRoutePattern({ route: { path: 42 }, baseUrl: '' } as unknown as Request)).toBe(UNMATCHED_ROUTE);
  });

  it('SSE Content-Type 不区分大小写；普通路由不入只计数集合', () => {
    expect(isCountOnly('/api/v1/anything', 'text/event-stream')).toBe(true);
    expect(isCountOnly('/api/v1/anything', 'TEXT/EVENT-STREAM; charset=utf-8')).toBe(true);
    expect(isCountOnly('/api/v1/health/ready', undefined)).toBe(true);
    expect(isCountOnly('/api/v1/ops/metrics/prometheus', 'text/plain')).toBe(true);
    expect(isCountOnly('/api/v1/works', 'application/json')).toBe(false);
    expect(isCountOnly('/api/v1/works', undefined)).toBe(false);
  });
});
