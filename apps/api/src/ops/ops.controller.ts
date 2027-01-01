import { timingSafeEqual } from 'node:crypto';
import { Controller, Get, Header, Headers, Inject, NotFoundException, Req } from '@nestjs/common';
import { env } from '../config/env';
import { ok, type RequestWithId } from '../common/http';
import { httpMetrics } from './http-metrics';
import { renderPrometheusText } from './prometheus-format';
import { OpsService } from './ops.service';

// M6 T01/T05 · 就绪探针与运维指标端点；R-1 增 Prometheus 文本端点（ADR-0008 §3.2）
//   GET /api/v1/health/ready             就绪（DB + Redis），未就绪 503；供 Compose healthcheck
//   GET /api/v1/ops/metrics              四类观测指标 + 07 collab 段（JSON）
//   GET /api/v1/ops/metrics/prometheus   同源数据 + HTTP 指标，Prometheus 文本格式 0.0.4；供 Prometheus 抓取
//   两个指标端点鉴权相同：Authorization: Bearer <token> 或 x-ops-token；
//   未配置 OPS_METRICS_TOKEN / 缺失 / 不匹配一律 404。
// 均无需登录：就绪探针由容器调用；指标端点用独立令牌而非会话，避免运维脚本依赖用户登录。

/**
 * Prometheus 文本格式 0.0.4（Prometheus 不校验 Content-Type，此值便于 curl / 抓包辨认）。
 * 参数顺序按 Express 经 content-type 规范化后的写法（charset 在前），与实际响应头逐字一致。
 */
export const PROMETHEUS_CONTENT_TYPE = 'text/plain; charset=utf-8; version=0.0.4';

const BEARER_PATTERN = /^Bearer\s+(\S+)$/i;

/** 取请求携带的令牌：优先 Authorization: Bearer（Prometheus authorization 配置），其次 x-ops-token */
export function extractOpsToken(authorization?: string, headerToken?: string): string | undefined {
  if (typeof authorization === 'string') {
    const bearer = authorization.match(BEARER_PATTERN)?.[1];
    if (bearer !== undefined) return bearer;
  }
  return typeof headerToken === 'string' && headerToken.length > 0 ? headerToken : undefined;
}

/** 恒定时间比较；未配置、缺失、不匹配均抛 404（不暴露端点存在性） */
export function assertOpsToken(provided: string | undefined): void {
  const expected = env.OPS_METRICS_TOKEN;
  if (!expected || provided === undefined) {
    throw new NotFoundException();
  }
  const given = Buffer.from(provided, 'utf8');
  const wanted = Buffer.from(expected, 'utf8');
  if (given.length !== wanted.length || !timingSafeEqual(given, wanted)) {
    throw new NotFoundException();
  }
}

@Controller()
export class OpsController {
  constructor(@Inject(OpsService) private readonly ops: OpsService) {}

  @Get('health/ready')
  @Header('Cache-Control', 'no-store')
  async ready(@Req() request: RequestWithId) {
    return ok(request, await this.ops.readiness());
  }

  @Get('ops/metrics')
  @Header('Cache-Control', 'no-store')
  async metrics(
    @Req() request: RequestWithId,
    @Headers('authorization') authorization?: string,
    @Headers('x-ops-token') headerToken?: string
  ) {
    assertOpsToken(extractOpsToken(authorization, headerToken));
    return ok(request, await this.ops.metrics(httpMetrics.snapshot()));
  }

  @Get('ops/metrics/prometheus')
  @Header('Cache-Control', 'no-store')
  @Header('Content-Type', PROMETHEUS_CONTENT_TYPE)
  async prometheus(
    @Req() request: RequestWithId,
    @Headers('authorization') authorization?: string,
    @Headers('x-ops-token') headerToken?: string
  ) {
    assertOpsToken(extractOpsToken(authorization, headerToken));
    // 同一份 HTTP 快照既算 JSON 段（collab.conflict_409）又渲染文本，避免两次读取之间计数漂移
    const http = httpMetrics.snapshot();
    const metrics = await this.ops.metrics(http);
    return renderPrometheusText({ metrics, http });
  }
}
