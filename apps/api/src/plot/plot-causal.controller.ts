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
import { plotCausalCheckupQuerySchema, updatePlotLinkRequestSchema } from '@storyforge/contracts';
import { SessionGuard } from '../auth/session.guard';
import { CsrfGuard } from '../auth/csrf.guard';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { ok, type AuthenticatedRequest } from '../common/http';
import { RuntimeFlagsService } from '../runtime-flags/runtime-flags.service';
import { PlotTreeService } from './plot-tree.service';

// M3c-6 T12 因果链接口层（因果链体检设计 §5.2）：
//   PATCH /works/:workId/plot-tree/links/:linkId  改因果类型 / 标签
//   GET   /works/:workId/plot-tree/causal-checkup  因果体检（C-01–C-05，按分支分组）
// 开关：PLOT_CAUSAL 关闭时两个端点都返回 404，旧路径不变。
// 批次 4（灰度计划 §三）：改走 runtimeFlags.isEnabled；RUNTIME_FLAGS_ENABLED=false 时等价 env 直读。
// 跨分支因果连线由服务层 409 PLOT_CAUSAL_BRANCH_MISMATCH 拒绝。

export const PLOT_CAUSAL_DISABLED = 'PLOT_CAUSAL_DISABLED';

type UpdatePlotLinkRequest = z.infer<typeof updatePlotLinkRequestSchema>;
type PlotCausalCheckupQuery = z.infer<typeof plotCausalCheckupQuerySchema>;

@Controller()
@UseGuards(SessionGuard)
export class PlotCausalController {
  constructor(
    @Inject(PlotTreeService) private readonly plotTree: PlotTreeService,
    @Inject(RuntimeFlagsService) private readonly runtimeFlags: RuntimeFlagsService
  ) {}

  private async assertEnabled(request: AuthenticatedRequest, workId: string): Promise<void> {
    const enabled = await this.runtimeFlags.isEnabled('PLOT_CAUSAL', {
      authorId: request.author.id,
      workId
    });
    if (!enabled) {
      throw new NotFoundException({
        code: PLOT_CAUSAL_DISABLED,
        message: '因果链体检功能未开启'
      });
    }
  }

  @Patch('works/:workId/plot-tree/links/:linkId')
  @UseGuards(CsrfGuard)
  async updateLink(
    @Req() request: AuthenticatedRequest,
    @Param('workId') workId: string,
    @Param('linkId') linkId: string,
    @Body(new ZodValidationPipe(updatePlotLinkRequestSchema)) input: UpdatePlotLinkRequest
  ) {
    await this.assertEnabled(request, workId);
    return ok(request, await this.plotTree.updateLink(request.author.id, workId, linkId, input));
  }

  @Get('works/:workId/plot-tree/causal-checkup')
  async checkup(
    @Req() request: AuthenticatedRequest,
    @Param('workId') workId: string,
    @Query(new ZodValidationPipe(plotCausalCheckupQuerySchema)) query: PlotCausalCheckupQuery
  ) {
    await this.assertEnabled(request, workId);
    return ok(request, await this.plotTree.getCausalCheckup(request.author.id, workId, query.branch_id));
  }
}
