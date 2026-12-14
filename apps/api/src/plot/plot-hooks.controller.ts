import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Inject,
  NotFoundException,
  Param,
  Patch,
  Post,
  Query,
  Req,
  UseGuards
} from '@nestjs/common';
import { z } from 'zod';
import {
  chapterHookCreateRequestSchema,
  chapterHookListQuerySchema,
  chapterHookPatchRequestSchema
} from '@storyforge/contracts';
import { env } from '../config/env';
import { SessionGuard } from '../auth/session.guard';
import { CsrfGuard } from '../auth/csrf.guard';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { ok, type AuthenticatedRequest } from '../common/http';
import { PlotHooksService } from './plot-hooks.service';

// M3c-6 T02 章末钩子接口层（设计 §四.2，技术方案 §四 A 组 6 端点）。
// 读取仅 SessionGuard；写操作额外 CsrfGuard（设计 §4.2 写审计）。
// 开关：PLOT_HOOKS 关闭时全部端点返回 404（02 §1.3），旧路径不变。

export const PLOT_HOOKS_DISABLED = 'PLOT_HOOKS_DISABLED';

type ChapterHookCreateRequest = z.infer<typeof chapterHookCreateRequestSchema>;
type ChapterHookPatchRequest = z.infer<typeof chapterHookPatchRequestSchema>;
type ChapterHookListQuery = z.infer<typeof chapterHookListQuerySchema>;

@Controller()
@UseGuards(SessionGuard)
export class PlotHooksController {
  constructor(@Inject(PlotHooksService) private readonly hooks: PlotHooksService) {}

  private assertEnabled(): void {
    if (!env.PLOT_HOOKS) {
      throw new NotFoundException({
        code: PLOT_HOOKS_DISABLED,
        message: '章末钩子功能未开启'
      });
    }
  }

  @Get('works/:workId/chapters/:chapterId/hooks')
  async listChapterHooks(
    @Req() request: AuthenticatedRequest,
    @Param('workId') workId: string,
    @Param('chapterId') chapterId: string
  ) {
    this.assertEnabled();
    return ok(request, { hooks: await this.hooks.listByChapter(request.author.id, workId, chapterId) });
  }

  @Post('works/:workId/chapters/:chapterId/hooks')
  @HttpCode(HttpStatus.CREATED)
  @UseGuards(CsrfGuard)
  async createHook(
    @Req() request: AuthenticatedRequest,
    @Param('workId') workId: string,
    @Param('chapterId') chapterId: string,
    @Body(new ZodValidationPipe(chapterHookCreateRequestSchema)) input: ChapterHookCreateRequest
  ) {
    this.assertEnabled();
    return ok(request, { hook: await this.hooks.create(request.author.id, workId, chapterId, input) });
  }

  @Patch('works/:workId/chapters/:chapterId/hooks/:hookId')
  @UseGuards(CsrfGuard)
  async patchHook(
    @Req() request: AuthenticatedRequest,
    @Param('workId') workId: string,
    @Param('chapterId') chapterId: string,
    @Param('hookId') hookId: string,
    @Body(new ZodValidationPipe(chapterHookPatchRequestSchema)) input: ChapterHookPatchRequest
  ) {
    this.assertEnabled();
    return ok(request, { hook: await this.hooks.patch(request.author.id, workId, chapterId, hookId, input) });
  }

  @Delete('works/:workId/chapters/:chapterId/hooks/:hookId')
  @HttpCode(HttpStatus.OK)
  @UseGuards(CsrfGuard)
  async deleteHook(
    @Req() request: AuthenticatedRequest,
    @Param('workId') workId: string,
    @Param('chapterId') chapterId: string,
    @Param('hookId') hookId: string
  ) {
    this.assertEnabled();
    return ok(request, await this.hooks.remove(request.author.id, workId, chapterId, hookId));
  }

  @Get('works/:workId/hooks')
  async listWorkHooks(
    @Req() request: AuthenticatedRequest,
    @Param('workId') workId: string,
    @Query(new ZodValidationPipe(chapterHookListQuerySchema)) query: ChapterHookListQuery
  ) {
    this.assertEnabled();
    return ok(request, { hooks: await this.hooks.listByWork(request.author.id, workId, query) });
  }

  @Get('works/:workId/hooks/checkup')
  async checkupHooks(
    @Req() request: AuthenticatedRequest,
    @Param('workId') workId: string
  ) {
    this.assertEnabled();
    return ok(request, await this.hooks.checkup(request.author.id, workId));
  }
}
