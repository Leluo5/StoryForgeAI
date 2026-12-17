import { Controller, Get, Inject, NotFoundException, Param, Query, Req, UseGuards } from '@nestjs/common';
import { z } from 'zod';
import { draftOriginQuerySchema } from '@storyforge/contracts';
import { SessionGuard } from '../auth/session.guard';
import { ok, type AuthenticatedRequest } from '../common/http';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { env } from '../config/env';
import { DRAFT_TRACE_DISABLED, DraftOriginService } from './draft-origin.service';

type DraftOriginQuery = z.infer<typeof draftOriginQuerySchema>;

/**
 * W25b F5 §2.12 草稿来源接口（只读，不提供回滚；回滚走版本）：
 *   GET /works/:workId/chapters/:chapterId/draft-origins?pid=           当前来源
 *   GET /works/:workId/chapters/:chapterId/draft-origins/:pid/history   历史链
 * 开关 PLOT_DRAFT_TRACE 默认关：关闭态两端点 404，且保存/接受/导入不写来源。
 */
@Controller()
@UseGuards(SessionGuard)
export class DraftOriginController {
  constructor(@Inject(DraftOriginService) private readonly origins: DraftOriginService) {}

  private assertEnabled(): void {
    if (!env.PLOT_DRAFT_TRACE) {
      throw new NotFoundException({ code: DRAFT_TRACE_DISABLED, message: '草稿来源功能未开启' });
    }
  }

  @Get('works/:workId/chapters/:chapterId/draft-origins')
  async list(
    @Req() request: AuthenticatedRequest,
    @Param('workId') workId: string,
    @Param('chapterId') chapterId: string,
    @Query(new ZodValidationPipe(draftOriginQuerySchema)) query: DraftOriginQuery
  ) {
    this.assertEnabled();
    return ok(request, await this.origins.list(request.author.id, workId, chapterId, query.pid));
  }

  @Get('works/:workId/chapters/:chapterId/draft-origins/:pid/history')
  async history(
    @Req() request: AuthenticatedRequest,
    @Param('workId') workId: string,
    @Param('chapterId') chapterId: string,
    @Param('pid') pid: string
  ) {
    this.assertEnabled();
    return ok(request, await this.origins.history(request.author.id, workId, chapterId, pid));
  }
}
