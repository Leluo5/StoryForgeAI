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
  adoptPlotForkRequestSchema,
  createPlotForksRequestSchema
} from '@storyforge/contracts';
import { CsrfGuard } from '../auth/csrf.guard';
import { SessionGuard } from '../auth/session.guard';
import { ok, type AuthenticatedRequest } from '../common/http';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { RuntimeFlagsService } from '../runtime-flags/runtime-flags.service';
import { PLOT_DERIVE_FORK_DISABLED, PlotForkService } from './plot-fork.service';

type CreatePlotForksRequest = z.infer<typeof createPlotForksRequestSchema>;
type AdoptPlotForkRequest = z.infer<typeof adoptPlotForkRequestSchema>;

// W17 分叉推衍接口（剧情强化设计 §2.2）：
//   POST /works/:workId/plot-tree/derivations/:sessionId/forks          创建 2–3 条分叉
//   GET  /works/:workId/plot-tree/derivations/:sessionId/forks/compare  并排比较
//   POST /works/:workId/plot-tree/forks/:forkId/continue                续推单条分叉
//   POST /works/:workId/plot-tree/forks/:forkId/adopt                   采纳回写主树/分支
//   POST /works/:workId/plot-tree/forks/:forkId/discard                 丢弃未采纳分叉（§2.3 验收）
// 设计稿路径省略了 works/:workId，本仓库统一带作品前缀做归属校验，语义不变。
// 开关 PLOT_DERIVE_FORK 默认关：关闭时四端点 404，线性推衍与候选回写路径不受影响。
// 批次 3（灰度计划 §三）：改走运行态开关，按「作者 + 作品」双约束解析，错误码与响应形状不变。
@Controller()
@UseGuards(SessionGuard)
export class PlotForkController {
  constructor(
    @Inject(PlotForkService) private readonly forks: PlotForkService,
    @Inject(RuntimeFlagsService) private readonly runtimeFlags: RuntimeFlagsService
  ) {}

  /** 运行态开关判断（RUNTIME_FLAGS_ENABLED=false 时等价 env 直读） */
  private async assertEnabled(request: AuthenticatedRequest, workId: string): Promise<void> {
    const enabled = await this.runtimeFlags.isEnabled('PLOT_DERIVE_FORK', {
      authorId: request.author.id,
      workId
    });
    if (!enabled) {
      throw new NotFoundException({ code: PLOT_DERIVE_FORK_DISABLED, message: '分叉推衍功能未开启' });
    }
  }

  @Post('works/:workId/plot-tree/derivations/:sessionId/forks')
  @HttpCode(HttpStatus.CREATED)
  @UseGuards(CsrfGuard)
  async createForks(
    @Req() request: AuthenticatedRequest,
    @Param('workId') workId: string,
    @Param('sessionId') sessionId: string,
    @Body(new ZodValidationPipe(createPlotForksRequestSchema)) input: CreatePlotForksRequest
  ) {
    await this.assertEnabled(request, workId);
    return ok(request, await this.forks.createForks(request.author.id, workId, sessionId, input));
  }

  @Get('works/:workId/plot-tree/derivations/:sessionId/forks/compare')
  async compareForks(
    @Req() request: AuthenticatedRequest,
    @Param('workId') workId: string,
    @Param('sessionId') sessionId: string
  ) {
    await this.assertEnabled(request, workId);
    return ok(request, await this.forks.compareForks(request.author.id, workId, sessionId));
  }

  @Post('works/:workId/plot-tree/forks/:forkId/continue')
  @HttpCode(HttpStatus.OK)
  @UseGuards(CsrfGuard)
  async continueFork(
    @Req() request: AuthenticatedRequest,
    @Param('workId') workId: string,
    @Param('forkId') forkId: string
  ) {
    await this.assertEnabled(request, workId);
    return ok(request, await this.forks.continueFork(request.author.id, workId, forkId));
  }

  @Post('works/:workId/plot-tree/forks/:forkId/adopt')
  @HttpCode(HttpStatus.OK)
  @UseGuards(CsrfGuard)
  async adoptFork(
    @Req() request: AuthenticatedRequest,
    @Param('workId') workId: string,
    @Param('forkId') forkId: string,
    @Body(new ZodValidationPipe(adoptPlotForkRequestSchema)) input: AdoptPlotForkRequest
  ) {
    await this.assertEnabled(request, workId);
    return ok(request, await this.forks.adoptFork(request.author.id, workId, forkId, input));
  }

  // 补充设计 §2.3「未采纳分叉可丢弃」：只置只读状态，不写主树、不删记录
  @Post('works/:workId/plot-tree/forks/:forkId/discard')
  @HttpCode(HttpStatus.OK)
  @UseGuards(CsrfGuard)
  async discardFork(
    @Req() request: AuthenticatedRequest,
    @Param('workId') workId: string,
    @Param('forkId') forkId: string
  ) {
    await this.assertEnabled(request, workId);
    return ok(request, await this.forks.discardFork(request.author.id, workId, forkId));
  }
}
