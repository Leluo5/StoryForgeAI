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
import { plotTemplatePreviewRequestSchema } from '@storyforge/contracts';
import { CsrfGuard } from '../auth/csrf.guard';
import { SessionGuard } from '../auth/session.guard';
import { ok, type AuthenticatedRequest } from '../common/http';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { RuntimeFlagsService } from '../runtime-flags/runtime-flags.service';
import { PLOT_TEMPLATE_DISABLED, PlotTemplateService } from './plot-template.service';

// M3c-6 T19 节拍表落树接口（节拍表落树设计 §5.2）：
//   POST /works/:workId/plot-tree/template-drafts                 预览并创建草稿
//   GET  /works/:workId/plot-tree/template-drafts/:draftId        读取草稿（过期 410）
//   POST /works/:workId/plot-tree/template-drafts/:draftId/commit 提交落树（幂等）
//   POST /works/:workId/plot-tree/template-drafts/:draftId/discard 丢弃草稿
// 开关 PLOT_TEMPLATE_APPLY 默认关：关闭时四端点 404，旧 /generations 路径不受影响（B-11）。
// 批次 3（灰度计划 §三）：改走运行态开关，按「作者 + 作品」双约束解析，错误码与响应形状不变。

type PreviewRequest = z.infer<typeof plotTemplatePreviewRequestSchema>;

@Controller('works/:workId/plot-tree/template-drafts')
@UseGuards(SessionGuard)
export class PlotTemplateController {
  constructor(
    @Inject(PlotTemplateService) private readonly templates: PlotTemplateService,
    @Inject(RuntimeFlagsService) private readonly runtimeFlags: RuntimeFlagsService
  ) {}

  /** 运行态开关判断（RUNTIME_FLAGS_ENABLED=false 时等价 env 直读） */
  private async assertEnabled(request: AuthenticatedRequest, workId: string): Promise<void> {
    const enabled = await this.runtimeFlags.isEnabled('PLOT_TEMPLATE_APPLY', {
      authorId: request.author.id,
      workId
    });
    if (!enabled) {
      throw new NotFoundException({ code: PLOT_TEMPLATE_DISABLED, message: '节拍表落树功能未开启' });
    }
  }

  @Post()
  @UseGuards(CsrfGuard)
  async preview(
    @Req() request: AuthenticatedRequest,
    @Param('workId') workId: string,
    @Body(new ZodValidationPipe(plotTemplatePreviewRequestSchema)) input: PreviewRequest
  ) {
    await this.assertEnabled(request, workId);
    return ok(request, await this.templates.preview(request.author.id, workId, input));
  }

  @Get(':draftId')
  async get(
    @Req() request: AuthenticatedRequest,
    @Param('workId') workId: string,
    @Param('draftId') draftId: string
  ) {
    await this.assertEnabled(request, workId);
    return ok(request, await this.templates.get(request.author.id, workId, draftId));
  }

  @Post(':draftId/commit')
  @HttpCode(HttpStatus.OK)
  @UseGuards(CsrfGuard)
  async commit(
    @Req() request: AuthenticatedRequest,
    @Param('workId') workId: string,
    @Param('draftId') draftId: string
  ) {
    await this.assertEnabled(request, workId);
    return ok(request, await this.templates.commit(request.author.id, workId, draftId));
  }

  @Post(':draftId/discard')
  @HttpCode(HttpStatus.OK)
  @UseGuards(CsrfGuard)
  async discard(
    @Req() request: AuthenticatedRequest,
    @Param('workId') workId: string,
    @Param('draftId') draftId: string
  ) {
    await this.assertEnabled(request, workId);
    return ok(request, await this.templates.discard(request.author.id, workId, draftId));
  }
}
