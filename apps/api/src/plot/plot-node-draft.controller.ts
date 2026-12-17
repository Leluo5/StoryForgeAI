import {
  Body,
  Controller,
  HttpCode,
  HttpStatus,
  Inject,
  NotFoundException,
  Param,
  Post,
  Req,
  Res,
  UseGuards
} from '@nestjs/common';
import type { Response } from 'express';
import { z } from 'zod';
import {
  acceptPlotNodeDraftRequestSchema,
  createPlotNodeDraftRequestSchema
} from '@storyforge/contracts';
import { CsrfGuard } from '../auth/csrf.guard';
import { SessionGuard } from '../auth/session.guard';
import { ok, type AuthenticatedRequest } from '../common/http';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { env } from '../config/env';
import { PLOT_NODE_DRAFT_DISABLED, PlotNodeDraftService } from './plot-node-draft.service';

type CreatePlotNodeDraftRequest = z.infer<typeof createPlotNodeDraftRequestSchema>;
type AcceptPlotNodeDraftRequest = z.infer<typeof acceptPlotNodeDraftRequestSchema>;

// W17 T08 节点到正文接口（剧情强化设计 §五）：
//   POST /works/:workId/plot-tree/nodes/:nodeId/draft              起草本章（只进修订集）
//   POST /works/:workId/plot-tree/nodes/:nodeId/draft/:taskId/accept  接受并回写锚点（source=draft）
// 设计稿路径为 /plot/nodes/:id/draft，本仓库统一带 works 前缀并归入 plot-tree 命名空间，语义不变。
// 开关 PLOT_NODE_DRAFT 默认关：关闭时两端点 404，既有剧情/章节路径不受影响。
@Controller()
@UseGuards(SessionGuard)
export class PlotNodeDraftController {
  constructor(@Inject(PlotNodeDraftService) private readonly drafts: PlotNodeDraftService) {}

  private assertEnabled(): void {
    if (!env.PLOT_NODE_DRAFT) {
      throw new NotFoundException({
        code: PLOT_NODE_DRAFT_DISABLED,
        message: '节点起草功能未开启'
      });
    }
  }

  @Post('works/:workId/plot-tree/nodes/:nodeId/draft')
  @UseGuards(CsrfGuard)
  async createDraft(
    @Req() request: AuthenticatedRequest,
    @Param('workId') workId: string,
    @Param('nodeId') nodeId: string,
    @Body(new ZodValidationPipe(createPlotNodeDraftRequestSchema)) input: CreatePlotNodeDraftRequest,
    @Res({ passthrough: true }) response: Response
  ) {
    this.assertEnabled();
    const result = await this.drafts.createDraft(request.author.id, workId, nodeId, input);
    // 幂等命中原任务返回 200；新建返回 201（与 AI 任务创建口径一致）
    response.status(result.draft.created ? HttpStatus.CREATED : HttpStatus.OK);
    return ok(request, result);
  }

  @Post('works/:workId/plot-tree/nodes/:nodeId/draft/:taskId/accept')
  @HttpCode(HttpStatus.OK)
  @UseGuards(CsrfGuard)
  async acceptDraft(
    @Req() request: AuthenticatedRequest,
    @Param('workId') workId: string,
    @Param('nodeId') nodeId: string,
    @Param('taskId') taskId: string,
    @Body(new ZodValidationPipe(acceptPlotNodeDraftRequestSchema)) input: AcceptPlotNodeDraftRequest
  ) {
    this.assertEnabled();
    return ok(request, await this.drafts.acceptDraft(request.author.id, workId, nodeId, taskId, input));
  }
}
