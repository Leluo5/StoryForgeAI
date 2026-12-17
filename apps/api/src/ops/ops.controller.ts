import { Controller, Get, Header, Headers, Inject, NotFoundException, Req } from '@nestjs/common';
import { env } from '../config/env';
import { ok, type RequestWithId } from '../common/http';
import { OpsService } from './ops.service';

// M6 T01/T05 · 就绪探针与运维指标端点
//   GET /api/v1/health/ready   就绪（DB + Redis），未就绪 503；供 Compose healthcheck
//   GET /api/v1/ops/metrics    四类观测指标；需 x-ops-token，未配置 OPS_METRICS_TOKEN 时 404
// 均无需登录：就绪探针由容器调用；指标端点用独立令牌而非会话，避免运维脚本依赖用户登录。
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
  async metrics(@Req() request: RequestWithId, @Headers('x-ops-token') token?: string) {
    if (!env.OPS_METRICS_TOKEN || token !== env.OPS_METRICS_TOKEN) {
      // 未配置或令牌不匹配统一 404，不暴露端点存在性
      throw new NotFoundException();
    }
    return ok(request, await this.ops.metrics());
  }
}
