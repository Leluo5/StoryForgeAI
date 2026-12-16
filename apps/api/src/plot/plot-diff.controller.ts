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
  Req,
  UseGuards
} from '@nestjs/common';
import { z } from 'zod';
import {
  createPlotGenerationDiffRequestSchema,
  mergePlotGenerationDiffRequestSchema
} from '@storyforge/contracts';
import { CsrfGuard } from '../auth/csrf.guard';
import { SessionGuard } from '../auth/session.guard';
import { ok, type AuthenticatedRequest } from '../common/http';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { env } from '../config/env';
import { PLOT_DIFF_DISABLED, PlotDiffService } from './plot-diff.service';

type CreatePlotGenerationDiffRequest = z.infer<typeof createPlotGenerationDiffRequestSchema>;
type MergePlotGenerationDiffRequest = z.infer<typeof mergePlotGenerationDiffRequestSchema>;

// W17 T04/T05 增量建树与差异合并（剧情强化设计 §3.2）：
//   POST /works/:workId/plot-tree/generate/diff                  选定章节区间重新解析
//   GET  /works/:workId/plot-tree/generate/diff/:draftId         差异预览（新增/修改/待删）
//   POST /works/:workId/plot-tree/generate/diff/:draftId/merge   事务合并（默认只追加）
// 设计稿路径省略了 works/:workId，本仓库统一带作品前缀做归属校验，语义不变。
// 开关 PLOT_DIFF_MERGE 默认关：关闭时三端点 404，既有 /generations 自动建树不受影响。
@Controller()
@UseGuards(SessionGuard)
export class PlotDiffController {
  constructor(@Inject(PlotDiffService) private readonly diffs: PlotDiffService) {}

  private assertEnabled(): void {
    if (!env.PLOT_DIFF_MERGE) {
      throw new NotFoundException({ code: PLOT_DIFF_DISABLED, message: '增量建树功能未开启' });
    }
  }

  @Post('works/:workId/plot-tree/generate/diff')
  @HttpCode(HttpStatus.ACCEPTED)
  @UseGuards(CsrfGuard)
  async create(
    @Req() request: AuthenticatedRequest,
    @Param('workId') workId: string,
    @Body(new ZodValidationPipe(createPlotGenerationDiffRequestSchema)) input: CreatePlotGenerationDiffRequest
  ) {
    this.assertEnabled();
    return ok(request, await this.diffs.create(request.author.id, workId, input));
  }

  @Get('works/:workId/plot-tree/generate/diff/:draftId')
  async getDiff(
    @Req() request: AuthenticatedRequest,
    @Param('workId') workId: string,
    @Param('draftId') draftId: string
  ) {
    this.assertEnabled();
    return ok(request, await this.diffs.getDiff(request.author.id, workId, draftId));
  }

  @Post('works/:workId/plot-tree/generate/diff/:draftId/merge')
  @HttpCode(HttpStatus.OK)
  @UseGuards(CsrfGuard)
  async merge(
    @Req() request: AuthenticatedRequest,
    @Param('workId') workId: string,
    @Param('draftId') draftId: string,
    @Body(new ZodValidationPipe(mergePlotGenerationDiffRequestSchema)) input: MergePlotGenerationDiffRequest
  ) {
    this.assertEnabled();
    return ok(request, await this.diffs.merge(request.author.id, workId, draftId, input));
  }
}
