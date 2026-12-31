import type { NextFunction, Request, Response } from 'express';

// R-1 · 进程内 HTTP 指标（ADR-0008 §3.2）：供 GET /api/v1/ops/metrics/prometheus 以计数器 + 直方图暴露。
//   - 计数器  storyforge_http_requests_total{method,route,status}
//   - 直方图  storyforge_http_request_duration_seconds（累计桶 + _sum + _count）
//     桶边界含灰度放量计划 §五 的阈值：读 0.8s / 写 1.5s / 一致性检查 3s
//   - 只计数不入直方图：SSE 响应（连接时长会污染读 P95）、就绪探针、指标端点自身
//   - 进程内累计（重启归零）；窗口与分位由 Prometheus 端 rate() / histogram_quantile() 计算
export const HTTP_DURATION_BUCKETS_S: readonly number[] = [0.01, 0.025, 0.05, 0.1, 0.2, 0.4, 0.8, 1.5, 3, 5, 10];

/** 这些路由只计数不入直方图（探针与抓取自身恒快，会拉低读 P95） */
const COUNT_ONLY_ROUTES = new Set([
  '/api/v1/health/ready',
  '/api/v1/ops/metrics',
  '/api/v1/ops/metrics/prometheus'
]);

export const UNMATCHED_ROUTE = 'unmatched';

export interface HttpObservation {
  method: string;
  /** Express 路由模式（含全局前缀，如 /api/v1/works/:workId/chapters）；未匹配为 unmatched */
  route: string;
  status: number;
  durationSeconds: number;
  /** 只计数不入直方图 */
  countOnly?: boolean;
}

export interface HttpMetricKey {
  method: string;
  route: string;
}

export interface HttpMetricsSnapshot {
  /** storyforge_http_requests_total */
  requests: Array<HttpMetricKey & { status: number; count: number }>;
  /** storyforge_http_request_duration_seconds（累计桶计数） */
  durations: Array<HttpMetricKey & { buckets: number[]; sum: number; count: number }>;
}

function keyOf(method: string, route: string, status?: number): string {
  return status === undefined ? `${method} ${route}` : `${method} ${route} ${status}`;
}

export class HttpMetricsRegistry {
  private readonly requests = new Map<string, HttpMetricKey & { status: number; count: number }>();
  private readonly durations = new Map<string, HttpMetricKey & { buckets: number[]; sum: number; count: number }>();

  observe(observation: HttpObservation): void {
    const requestKey = keyOf(observation.method, observation.route, observation.status);
    const request = this.requests.get(requestKey);
    if (request) request.count += 1;
    else this.requests.set(requestKey, { method: observation.method, route: observation.route, status: observation.status, count: 1 });

    if (observation.countOnly === true) return;
    const durationKey = keyOf(observation.method, observation.route);
    const duration = this.durations.get(durationKey);
    if (duration) {
      this.observeDuration(duration, observation.durationSeconds);
    } else {
      const created = {
        method: observation.method,
        route: observation.route,
        buckets: new Array<number>(HTTP_DURATION_BUCKETS_S.length).fill(0),
        sum: 0,
        count: 0
      };
      this.observeDuration(created, observation.durationSeconds);
      this.durations.set(durationKey, created);
    }
  }

  /** 累计桶：耗时落在哪个边界以内，该桶及其后所有桶各加一 */
  private observeDuration(target: { buckets: number[]; sum: number; count: number }, seconds: number): void {
    for (let index = 0; index < HTTP_DURATION_BUCKETS_S.length; index += 1) {
      if (seconds <= (HTTP_DURATION_BUCKETS_S[index] ?? Number.POSITIVE_INFINITY)) {
        target.buckets[index] = (target.buckets[index] ?? 0) + 1;
      }
    }
    target.sum += seconds;
    target.count += 1;
  }

  /** 按键排序，保证输出确定 */
  snapshot(): HttpMetricsSnapshot {
    const byKey = (a: HttpMetricKey, b: HttpMetricKey): number =>
      keyOf(a.method, a.route).localeCompare(keyOf(b.method, b.route));
    return {
      requests: [...this.requests.values()]
        .sort((a, b) => keyOf(a.method, a.route, a.status).localeCompare(keyOf(b.method, b.route, b.status)))
        .map((entry) => ({ method: entry.method, route: entry.route, status: entry.status, count: entry.count })),
      durations: [...this.durations.values()]
        .sort(byKey)
        .map((entry) => ({
          method: entry.method,
          route: entry.route,
          buckets: [...entry.buckets],
          sum: entry.sum,
          count: entry.count
        }))
    };
  }
}

/** 进程内单例：中间件写入，指标端点读取 */
export const httpMetrics = new HttpMetricsRegistry();

/** 取 Express 匹配到的路由模式；未匹配（404）或模式异常时退回 unmatched */
export function resolveRoutePattern(request: Request): string {
  const route = (request as { route?: { path?: unknown } }).route;
  const path = route?.path;
  const pattern = Array.isArray(path) ? path[0] : path;
  if (typeof pattern !== 'string' || pattern.length === 0) return UNMATCHED_ROUTE;
  const baseUrl = typeof request.baseUrl === 'string' ? request.baseUrl : '';
  return `${baseUrl}${pattern}`;
}

/** SSE 响应、探针与指标端点自身只计数 */
export function isCountOnly(route: string, contentType: unknown): boolean {
  if (typeof contentType === 'string' && contentType.toLowerCase().startsWith('text/event-stream')) {
    return true;
  }
  return COUNT_ONLY_ROUTES.has(route);
}

/** 挂在所有路由之前（含 404）；响应 finish 时记录 */
export function createHttpMetricsMiddleware(registry: HttpMetricsRegistry = httpMetrics) {
  return (request: Request, response: Response, next: NextFunction): void => {
    const startedAt = process.hrtime.bigint();
    response.on('finish', () => {
      const route = resolveRoutePattern(request);
      registry.observe({
        method: request.method,
        route,
        status: response.statusCode,
        durationSeconds: Number(process.hrtime.bigint() - startedAt) / 1_000_000_000,
        countOnly: isCountOnly(route, response.getHeader('Content-Type'))
      });
    });
    next();
  };
}
