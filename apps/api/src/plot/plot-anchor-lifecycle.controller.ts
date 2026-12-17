import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Inject,
  NotFoundException,
  Param,
  Post,
  Query,
  Req,
  UseGuards
} from '@nestjs/common';
import { z } from 'zod';
import {
  batchPlotAnchorRequestSchema,
  detachPlotAnchorRequestSchema,
  plotAnchorLifecycleQuerySchema,
  rebindPlotAnchorRequestSchema
} from '@storyforge/contracts';
import { CsrfGuard } from '../auth/csrf.guard';
import { SessionGuard } from '../auth/session.guard';
import { ok, type AuthenticatedRequest } from '../common/http';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { env } from '../config/env';
import { PlotAnchorLifecycleService } from './plot-anchor-lifecycle.service';

type PlotAnchorLifecycleQuery = z.infer<typeof plotAnchorLifecycleQuerySchema>;
type RebindPlotAnchorRequest = z.infer<typeof rebindPlotAnchorRequestSchema>;
type BatchPlotAnchorRequest = z.infer<typeof batchPlotAnchorRequestSchema>;

export const PLOT_ANCHOR_LIFECYCLE_DISABLED = 'PLOT_ANCHOR_LIFECYCLE_DISABLED';

/**
 * W25b F4 §2.11 锚点后半程接口：
 *   GET  /works/:workId/plot-anchors?status=invalid&chapterId=   失效/生效列表
 *   POST /works/:workId/plot-anchors/:id/rebind                 重挂到同章新段落
 *   POST /works/:workId/plot-anchors/:id/detach                 解除关联（保留事件）
 *   POST /works/:workId/plot-anchors/batch-rebind               批量重挂/解除（≤100）
 * 开关 PLOT_ANCHOR_LIFECYCLE 默认关：关闭态四端点 404，既有锚点路径不变。
 */
@Controller()
@UseGuards(SessionGuard)
export class PlotAnchorLifecycleController {
  constructor(@Inject(PlotAnchorLifecycleService) private readonly lifecycle: PlotAnchorLifecycleService) {}

  private assertEnabled(): void {
    if (!env.PLOT_ANCHOR_LIFECYCLE) {
      throw new NotFoundException({
        code: PLOT_ANCHOR_LIFECYCLE_DISABLED,
        message: '锚点生命周期功能未开启'
      });
    }
  }

  @Get('works/:workId/plot-anchors')
  async listAnchors(
    @Req() request: AuthenticatedRequest,
    @Param('workId') workId: string,
    @Query(new ZodValidationPipe(plotAnchorLifecycleQuerySchema)) query: PlotAnchorLifecycleQuery
  ) {
    this.assertEnabled();
    return ok(request, { anchors: await this.lifecycle.list(request.author.id, workId, query) });
  }

  @Post('works/:workId/plot-anchors/:anchorId/rebind')
  @HttpCode(HttpStatus.OK)
  @UseGuards(CsrfGuard)
  async rebind(
    @Req() request: AuthenticatedRequest,
    @Param('workId') workId: string,
    @Param('anchorId') anchorId: string,
    @Body(new ZodValidationPipe(rebindPlotAnchorRequestSchema)) input: RebindPlotAnchorRequest
  ) {
    this.assertEnabled();
    return ok(request, await this.lifecycle.rebind(request.author.id, workId, anchorId, input));
  }

  @Post('works/:workId/plot-anchors/:anchorId/detach')
  @HttpCode(HttpStatus.OK)
  @UseGuards(CsrfGuard)
  async detach(
    @Req() request: AuthenticatedRequest,
    @Param('workId') workId: string,
    @Param('anchorId') anchorId: string
  ) {
    this.assertEnabled();
    return ok(request, await this.lifecycle.detach(request.author.id, workId, anchorId));
  }

  @Post('works/:workId/plot-anchors/batch-rebind')
  @HttpCode(HttpStatus.OK)
  @UseGuards(CsrfGuard)
  async batch(
    @Req() request: AuthenticatedRequest,
    @Param('workId') workId: string,
    @Body(new ZodValidationPipe(batchPlotAnchorRequestSchema)) input: BatchPlotAnchorRequest
  ) {
    this.assertEnabled();
    return ok(request, await this.lifecycle.batch(request.author.id, workId, input));
  }
}
