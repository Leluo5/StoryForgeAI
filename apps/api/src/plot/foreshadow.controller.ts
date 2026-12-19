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
  foreshadowCreateRequestSchema,
  foreshadowEventCreateRequestSchema,
  foreshadowListQuerySchema,
  foreshadowPatchRequestSchema
} from '@storyforge/contracts';
import { SessionGuard } from '../auth/session.guard';
import { CsrfGuard } from '../auth/csrf.guard';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { ok, type AuthenticatedRequest } from '../common/http';
import { RuntimeFlagsService } from '../runtime-flags/runtime-flags.service';
import { ForeshadowService } from './foreshadow.service';

// W25a F1 §2.8 伏笔台账接口层（设计 §2.3，5 端点）。
// 开关：PLOT_FORESHADOW 关闭时全部端点返回 404（剧情强化设计 §〇 / M3c-11 补口），数据保留。
// 读取仅 SessionGuard；写操作额外 CsrfGuard，写审计在服务层。
export const PLOT_FORESHADOW_DISABLED = 'PLOT_FORESHADOW_DISABLED';

type ForeshadowCreateRequest = z.infer<typeof foreshadowCreateRequestSchema>;
type ForeshadowPatchRequest = z.infer<typeof foreshadowPatchRequestSchema>;
type ForeshadowListQuery = z.infer<typeof foreshadowListQuerySchema>;
type ForeshadowEventCreateRequest = z.infer<typeof foreshadowEventCreateRequestSchema>;

@Controller()
@UseGuards(SessionGuard)
export class ForeshadowController {
  constructor(
    @Inject(ForeshadowService) private readonly foreshadows: ForeshadowService,
    @Inject(RuntimeFlagsService) private readonly runtimeFlags: RuntimeFlagsService
  ) {}

  // 运行态开关试点（技术方案 v1.0 §9.1 B6）：PLOT_FORESHADOW 改走 runtimeFlags.isEnabled。
  // RUNTIME_FLAGS_ENABLED=false（默认）时该方法内部直接返回 env.PLOT_FORESHADOW，行为与改造前一致。
  private async assertEnabled(request: AuthenticatedRequest, workId?: string): Promise<void> {
    const enabled = await this.runtimeFlags.isEnabled('PLOT_FORESHADOW', {
      authorId: request.author.id,
      workId
    });
    if (!enabled) {
      throw new NotFoundException({
        code: PLOT_FORESHADOW_DISABLED,
        message: '伏笔台账功能未开启'
      });
    }
  }

  /** 伏笔列表：状态 / 章节 / 逾期 / 关键字过滤 */
  @Get('works/:workId/foreshadows')
  async list(
    @Req() request: AuthenticatedRequest,
    @Param('workId') workId: string,
    @Query(new ZodValidationPipe(foreshadowListQuerySchema)) query: ForeshadowListQuery
  ) {
    await this.assertEnabled(request, workId);
    return ok(request, await this.foreshadows.list(workId, request.author.id, query));
  }

  /** 新建伏笔 + 首条 planted 事件（同一事务） */
  @Post('works/:workId/foreshadows')
  @HttpCode(HttpStatus.CREATED)
  @UseGuards(CsrfGuard)
  async create(
    @Req() request: AuthenticatedRequest,
    @Param('workId') workId: string,
    @Body(new ZodValidationPipe(foreshadowCreateRequestSchema)) input: ForeshadowCreateRequest
  ) {
    await this.assertEnabled(request, workId);
    return ok(request, await this.foreshadows.create(workId, request.author.id, input));
  }

  /** 事件列表（时间升序） */
  @Get('works/:workId/foreshadows/:foreshadowId/events')
  async listEvents(
    @Req() request: AuthenticatedRequest,
    @Param('workId') workId: string,
    @Param('foreshadowId') foreshadowId: string
  ) {
    await this.assertEnabled(request, workId);
    return ok(request, { events: await this.foreshadows.listEvents(workId, request.author.id, foreshadowId) });
  }

  /** 追加强化 / 回收 / 放弃事件（事务更新状态） */
  @Post('works/:workId/foreshadows/:foreshadowId/events')
  @HttpCode(HttpStatus.CREATED)
  @UseGuards(CsrfGuard)
  async addEvent(
    @Req() request: AuthenticatedRequest,
    @Param('workId') workId: string,
    @Param('foreshadowId') foreshadowId: string,
    @Body(new ZodValidationPipe(foreshadowEventCreateRequestSchema)) input: ForeshadowEventCreateRequest
  ) {
    await this.assertEnabled(request, workId);
    return ok(request, await this.foreshadows.addEvent(workId, request.author.id, foreshadowId, input));
  }

  /** 修改标题/摘要/重要度/计划回收章（不改状态） */
  @Patch('works/:workId/foreshadows/:foreshadowId')
  @UseGuards(CsrfGuard)
  async patch(
    @Req() request: AuthenticatedRequest,
    @Param('workId') workId: string,
    @Param('foreshadowId') foreshadowId: string,
    @Body(new ZodValidationPipe(foreshadowPatchRequestSchema)) input: ForeshadowPatchRequest
  ) {
    await this.assertEnabled(request, workId);
    return ok(request, { foreshadow: await this.foreshadows.patch(workId, request.author.id, foreshadowId, input) });
  }

  /** 删除伏笔：仅 abandoned 可删，否则 409 */
  @Delete('works/:workId/foreshadows/:foreshadowId')
  @HttpCode(HttpStatus.OK)
  @UseGuards(CsrfGuard)
  async remove(
    @Req() request: AuthenticatedRequest,
    @Param('workId') workId: string,
    @Param('foreshadowId') foreshadowId: string
  ) {
    await this.assertEnabled(request, workId);
    return ok(request, await this.foreshadows.remove(workId, request.author.id, foreshadowId));
  }
}
