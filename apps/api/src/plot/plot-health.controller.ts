import {
  Body,
  Controller,
  Get,
  Inject,
  NotFoundException,
  Param,
  Patch,
  Query,
  Req,
  UseGuards
} from '@nestjs/common';
import { z } from 'zod';
import { plotHealthQuerySchema, updatePlotNodeStatusRequestSchema } from '@storyforge/contracts';
import { CsrfGuard } from '../auth/csrf.guard';
import { SessionGuard } from '../auth/session.guard';
import { ok, type AuthenticatedRequest } from '../common/http';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { RuntimeFlagsService } from '../runtime-flags/runtime-flags.service';
import { PLOT_NODE_HEALTH_DISABLED, PlotHealthService } from './plot-health.service';

type PlotHealthQuery = z.infer<typeof plotHealthQuerySchema>;
type UpdatePlotNodeStatusRequest = z.infer<typeof updatePlotNodeStatusRequestSchema>;

// W17 T06 树可观测性接口（剧情强化设计 §4.2）：
//   GET   /works/:workId/plot-tree/health                作品级体检（孤立/断链/时间倒挂/分支未闭合）
//   PATCH /works/:workId/plot-tree/nodes/:nodeId/status  手改落笔状态（审计来源）
// 设计稿路径为 /plot/works/:workId/health，本仓库统一带 works 前缀并归入 plot-tree 命名空间，语义不变。
// 开关 PLOT_NODE_HEALTH 默认关：关闭时两端点 404，既有剧情读写路径不受影响。
// 批次 2（灰度计划 §三）：改走 runtimeFlags.isEnabled；RUNTIME_FLAGS_ENABLED=false 时等价 env 直读。
@Controller()
@UseGuards(SessionGuard)
export class PlotHealthController {
  constructor(
    @Inject(PlotHealthService) private readonly health: PlotHealthService,
    @Inject(RuntimeFlagsService) private readonly runtimeFlags: RuntimeFlagsService
  ) {}

  private async assertEnabled(request: AuthenticatedRequest, workId: string): Promise<void> {
    const enabled = await this.runtimeFlags.isEnabled('PLOT_NODE_HEALTH', {
      authorId: request.author.id,
      workId
    });
    if (!enabled) {
      throw new NotFoundException({
        code: PLOT_NODE_HEALTH_DISABLED,
        message: '剧情树体检功能未开启'
      });
    }
  }

  @Get('works/:workId/plot-tree/health')
  async getHealth(
    @Req() request: AuthenticatedRequest,
    @Param('workId') workId: string,
    @Query(new ZodValidationPipe(plotHealthQuerySchema)) query: PlotHealthQuery
  ) {
    await this.assertEnabled(request, workId);
    return ok(request, await this.health.getHealth(request.author.id, workId, query.refresh));
  }

  @Patch('works/:workId/plot-tree/nodes/:nodeId/status')
  @UseGuards(CsrfGuard)
  async updateNodeStatus(
    @Req() request: AuthenticatedRequest,
    @Param('workId') workId: string,
    @Param('nodeId') nodeId: string,
    @Body(new ZodValidationPipe(updatePlotNodeStatusRequestSchema)) input: UpdatePlotNodeStatusRequest
  ) {
    await this.assertEnabled(request, workId);
    return ok(request, await this.health.updateNodeStatus(request.author.id, workId, nodeId, input));
  }
}
