import { Controller, Get, Inject, NotFoundException, Param, Query, Req, UseGuards } from '@nestjs/common';
import { z } from 'zod';
import { draftOriginQuerySchema } from '@storyforge/contracts';
import { SessionGuard } from '../auth/session.guard';
import { ok, type AuthenticatedRequest } from '../common/http';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { RuntimeFlagsService } from '../runtime-flags/runtime-flags.service';
import { DRAFT_TRACE_DISABLED, DraftOriginService } from './draft-origin.service';

type DraftOriginQuery = z.infer<typeof draftOriginQuerySchema>;

/**
 * W25b F5 §2.12 草稿来源接口（只读，不提供回滚；回滚走版本）：
 *   GET /works/:workId/chapters/:chapterId/draft-origins?pid=           当前来源
 *   GET /works/:workId/chapters/:chapterId/draft-origins/:pid/history   历史链
 * 开关 PLOT_DRAFT_TRACE 默认关：关闭态两端点 404，且保存/接受/导入不写来源。
 * 批次 3（灰度计划 §三）：改走运行态开关，按「作者 + 作品」双约束解析，错误码与响应形状不变。
 */
@Controller()
@UseGuards(SessionGuard)
export class DraftOriginController {
  constructor(
    @Inject(DraftOriginService) private readonly origins: DraftOriginService,
    @Inject(RuntimeFlagsService) private readonly runtimeFlags: RuntimeFlagsService
  ) {}

  /** 运行态开关判断（RUNTIME_FLAGS_ENABLED=false 时等价 env 直读） */
  private async assertEnabled(request: AuthenticatedRequest, workId: string): Promise<void> {
    const enabled = await this.runtimeFlags.isEnabled('PLOT_DRAFT_TRACE', {
      authorId: request.author.id,
      workId
    });
    if (!enabled) {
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
    await this.assertEnabled(request, workId);
    return ok(request, await this.origins.list(request.author.id, workId, chapterId, query.pid));
  }

  @Get('works/:workId/chapters/:chapterId/draft-origins/:pid/history')
  async history(
    @Req() request: AuthenticatedRequest,
    @Param('workId') workId: string,
    @Param('chapterId') chapterId: string,
    @Param('pid') pid: string
  ) {
    await this.assertEnabled(request, workId);
    return ok(request, await this.origins.history(request.author.id, workId, chapterId, pid));
  }
}
