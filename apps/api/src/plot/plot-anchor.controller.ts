import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Inject,
  Param,
  Post,
  Req,
  UseGuards
} from '@nestjs/common';
import { z } from 'zod';
import { createPlotTextAnchorRequestSchema } from '@storyforge/contracts';
import { SessionGuard } from '../auth/session.guard';
import { CsrfGuard } from '../auth/csrf.guard';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { ok, type AuthenticatedRequest } from '../common/http';
import { RuntimeFlagsService } from '../runtime-flags/runtime-flags.service';
import { PlotAnchorService } from './plot-anchor.service';
import { PlotAnchorLifecycleService } from './plot-anchor-lifecycle.service';

type CreatePlotTextAnchorRequest = z.infer<typeof createPlotTextAnchorRequestSchema>;

/**
 * M3c-4 正文锚点接口（T10）：节点关联列表/建立/解除/重校验 + 章节反查。
 */
@Controller()
@UseGuards(SessionGuard)
export class PlotAnchorController {
  constructor(
    @Inject(PlotAnchorService) private readonly anchors: PlotAnchorService,
    // W25b §2.11：开启生命周期时，打开节点详情先做带时间戳/事件的惰性校验
    @Inject(PlotAnchorLifecycleService) private readonly lifecycle: PlotAnchorLifecycleService,
    @Inject(RuntimeFlagsService) private readonly runtimeFlags: RuntimeFlagsService
  ) {}

  @Get('works/:workId/plot-tree/nodes/:nodeId/text-anchors')
  async listAnchors(
    @Req() request: AuthenticatedRequest,
    @Param('workId') workId: string,
    @Param('nodeId') nodeId: string
  ) {
    // 批次 3（灰度计划 §三）：惰性校验跟随 PLOT_ANCHOR_LIFECYCLE 运行态开关（作者 + 作品双约束）
    const lifecycleEnabled = await this.runtimeFlags.isEnabled('PLOT_ANCHOR_LIFECYCLE', {
      authorId: request.author.id,
      workId
    });
    if (lifecycleEnabled) {
      await this.lifecycle.validateNode(request.author.id, workId, nodeId).catch(() => undefined);
    }
    return ok(request, {
      anchors: await this.anchors.listAnchors(request.author.id, workId, nodeId)
    });
  }

  @Post('works/:workId/plot-tree/nodes/:nodeId/text-anchors')
  @HttpCode(HttpStatus.CREATED)
  @UseGuards(CsrfGuard)
  async createAnchor(
    @Req() request: AuthenticatedRequest,
    @Param('workId') workId: string,
    @Param('nodeId') nodeId: string,
    @Body(new ZodValidationPipe(createPlotTextAnchorRequestSchema)) input: CreatePlotTextAnchorRequest
  ) {
    const result = await this.anchors.createAnchor(request.author.id, workId, nodeId, input);
    return ok(request, { anchor: result.anchor, created: result.created });
  }

  @Post('works/:workId/plot-tree/nodes/:nodeId/text-anchors/validate')
  @HttpCode(HttpStatus.OK)
  @UseGuards(CsrfGuard)
  async validateAnchors(
    @Req() request: AuthenticatedRequest,
    @Param('workId') workId: string,
    @Param('nodeId') nodeId: string
  ) {
    return ok(request, {
      anchors: await this.anchors.validateAnchors(request.author.id, workId, nodeId)
    });
  }

  @Delete('works/:workId/plot-tree/nodes/:nodeId/text-anchors/:anchorId')
  @HttpCode(HttpStatus.OK)
  @UseGuards(CsrfGuard)
  async deleteAnchor(
    @Req() request: AuthenticatedRequest,
    @Param('workId') workId: string,
    @Param('nodeId') nodeId: string,
    @Param('anchorId') anchorId: string
  ) {
    return ok(request, await this.anchors.deleteAnchor(request.author.id, workId, nodeId, anchorId));
  }

  @Get('works/:workId/chapters/:chapterId/plot-node-refs')
  async listChapterRefs(
    @Req() request: AuthenticatedRequest,
    @Param('workId') workId: string,
    @Param('chapterId') chapterId: string
  ) {
    return ok(request, await this.anchors.listChapterRefs(request.author.id, workId, chapterId));
  }
}
