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
  plotFactCreateRequestSchema,
  plotFactEventChapterQuerySchema,
  plotFactEventCreateRequestSchema,
  plotFactListQuerySchema,
  plotFactMatrixQuerySchema,
  plotFactPatchRequestSchema,
  plotFactCheckupQuerySchema
} from '@storyforge/contracts';
import { SessionGuard } from '../auth/session.guard';
import { CsrfGuard } from '../auth/csrf.guard';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { ok, type AuthenticatedRequest } from '../common/http';
import { RuntimeFlagsService } from '../runtime-flags/runtime-flags.service';
import { PlotFactsService } from './plot-facts.service';

// M3c-6 T07 读者信息差地图接口层（设计 §5.2 接口表，11 端点）。
// 读取仅 SessionGuard；写操作额外 CsrfGuard（设计 §八 写审计）。
// 开关：PLOT_INFO_GAP 关闭时全部端点返回 404，旧路径不变。
// 批次 4（灰度计划 §三 v1.1 增补）：改走 runtimeFlags.isEnabled；ENABLED=false 时等价 env 直读。
// 路由注册顺序约束（设计 §5.2 末段，验收 I-13）：overview / matrix / checkup 等
// 静态段必须声明在 :factId 之前，否则会被当作 fact id 吞掉。

export const PLOT_INFO_GAP_DISABLED = 'PLOT_INFO_GAP_DISABLED';

type PlotFactCreateRequest = z.infer<typeof plotFactCreateRequestSchema>;
type PlotFactPatchRequest = z.infer<typeof plotFactPatchRequestSchema>;
type PlotFactListQuery = z.infer<typeof plotFactListQuerySchema>;
type PlotFactMatrixQuery = z.infer<typeof plotFactMatrixQuerySchema>;
type PlotFactEventCreateRequest = z.infer<typeof plotFactEventCreateRequestSchema>;
type PlotFactEventChapterQuery = z.infer<typeof plotFactEventChapterQuerySchema>;
type PlotFactCheckupQuery = z.infer<typeof plotFactCheckupQuerySchema>;

@Controller()
@UseGuards(SessionGuard)
export class PlotFactsController {
  constructor(
    @Inject(PlotFactsService) private readonly facts: PlotFactsService,
    @Inject(RuntimeFlagsService) private readonly runtimeFlags: RuntimeFlagsService
  ) {}

  private async assertEnabled(request: AuthenticatedRequest, workId: string): Promise<void> {
    const enabled = await this.runtimeFlags.isEnabled('PLOT_INFO_GAP', {
      authorId: request.author.id,
      workId
    });
    if (!enabled) {
      throw new NotFoundException({
        code: PLOT_INFO_GAP_DISABLED,
        message: '读者信息差地图功能未开启'
      });
    }
  }

  // ── 静态段（必须先于 :factId 注册，I-13） ──

  /** 地图数据：每条事实一行（读者获知章 / 知情角色 / 问题标记） */
  @Get('works/:workId/plot-facts/overview')
  async overview(@Req() request: AuthenticatedRequest, @Param('workId') workId: string) {
    await this.assertEnabled(request, workId);
    return ok(request, { overview: await this.facts.overview(workId, request.author.id) });
  }

  /** 截至某章的知情矩阵 */
  @Get('works/:workId/plot-facts/matrix')
  async matrix(
    @Req() request: AuthenticatedRequest,
    @Param('workId') workId: string,
    @Query(new ZodValidationPipe(plotFactMatrixQuerySchema)) query: PlotFactMatrixQuery
  ) {
    await this.assertEnabled(request, workId);
    return ok(request, {
      matrix: await this.facts.getMatrix(workId, request.author.id, query.chapter_id)
    });
  }

  /** 信息差体检（F-01–F-05） */
  @Get('works/:workId/plot-facts/checkup')
  async checkup(
    @Req() request: AuthenticatedRequest,
    @Param('workId') workId: string,
    @Query(new ZodValidationPipe(plotFactCheckupQuerySchema)) query: PlotFactCheckupQuery
  ) {
    await this.assertEnabled(request, workId);
    return ok(request, await this.facts.checkup(workId, request.author.id, query.fact_id));
  }

  /**
   * 本章事件（编辑器「本章信息差」侧栏，设计 §7.3）。
   * 路径静态段 events 必须先于 :factId 注册，否则会被当作事实 id（同 I-13）。
   */
  @Get('works/:workId/plot-facts/events')
  async listChapterEvents(
    @Req() request: AuthenticatedRequest,
    @Param('workId') workId: string,
    @Query(new ZodValidationPipe(plotFactEventChapterQuerySchema))
    query: PlotFactEventChapterQuery
  ) {
    await this.assertEnabled(request, workId);
    return ok(request, {
      events: await this.facts.listChapterEvents(workId, request.author.id, query.chapter_id)
    });
  }

  // ── 事实登记册（§4.1） ──
  /** 事实列表：status 过滤（默认 active，I-09）+ q 标题/摘要模糊 */
  @Get('works/:workId/plot-facts')
  async list(
    @Req() request: AuthenticatedRequest,
    @Param('workId') workId: string,
    @Query(new ZodValidationPipe(plotFactListQuerySchema)) query: PlotFactListQuery
  ) {
    await this.assertEnabled(request, workId);
    return ok(request, { facts: await this.facts.list(workId, request.author.id, query) });
  }

  /** 事实详情 */
  @Get('works/:workId/plot-facts/:factId')
  async detail(
    @Req() request: AuthenticatedRequest,
    @Param('workId') workId: string,
    @Param('factId') factId: string
  ) {
    await this.assertEnabled(request, workId);
    return ok(request, { fact: await this.facts.getById(workId, request.author.id, factId) });
  }

  /** 新建事实 */
  @Post('works/:workId/plot-facts')
  @HttpCode(HttpStatus.CREATED)
  @UseGuards(CsrfGuard)
  async create(
    @Req() request: AuthenticatedRequest,
    @Param('workId') workId: string,
    @Body(new ZodValidationPipe(plotFactCreateRequestSchema)) input: PlotFactCreateRequest
  ) {
    await this.assertEnabled(request, workId);
    return ok(request, { fact: await this.facts.create(workId, request.author.id, input) });
  }

  /** 修改事实（标题/摘要/计划揭示章节/归档） */
  @Patch('works/:workId/plot-facts/:factId')
  @UseGuards(CsrfGuard)
  async patch(
    @Req() request: AuthenticatedRequest,
    @Param('workId') workId: string,
    @Param('factId') factId: string,
    @Body(new ZodValidationPipe(plotFactPatchRequestSchema)) input: PlotFactPatchRequest
  ) {
    await this.assertEnabled(request, workId);
    return ok(request, { fact: await this.facts.patch(workId, request.author.id, factId, input) });
  }

  /** 归档事实（不物理删除） */
  @Delete('works/:workId/plot-facts/:factId')
  @HttpCode(HttpStatus.OK)
  @UseGuards(CsrfGuard)
  async archive(
    @Req() request: AuthenticatedRequest,
    @Param('workId') workId: string,
    @Param('factId') factId: string
  ) {
    await this.assertEnabled(request, workId);
    return ok(request, await this.facts.archive(workId, request.author.id, factId));
  }

  // ── 知情事件（§4.2） ──

  /** 事件列表（时间轴） */
  @Get('works/:workId/plot-facts/:factId/events')
  async listEvents(
    @Req() request: AuthenticatedRequest,
    @Param('workId') workId: string,
    @Param('factId') factId: string
  ) {
    await this.assertEnabled(request, workId);
    return ok(request, { events: await this.facts.listEvents(workId, request.author.id, factId) });
  }

  /** 追加事件 */
  @Post('works/:workId/plot-facts/:factId/events')
  @HttpCode(HttpStatus.CREATED)
  @UseGuards(CsrfGuard)
  async addEvent(
    @Req() request: AuthenticatedRequest,
    @Param('workId') workId: string,
    @Param('factId') factId: string,
    @Body(new ZodValidationPipe(plotFactEventCreateRequestSchema)) input: PlotFactEventCreateRequest
  ) {
    await this.assertEnabled(request, workId);
    return ok(request, { event: await this.facts.addEvent(workId, request.author.id, factId, input) });
  }

  /** 删除事件（重新推导，不缓存状态，I-06） */
  @Delete('works/:workId/plot-facts/:factId/events/:eventId')
  @HttpCode(HttpStatus.OK)
  @UseGuards(CsrfGuard)
  async removeEvent(
    @Req() request: AuthenticatedRequest,
    @Param('workId') workId: string,
    @Param('factId') factId: string,
    @Param('eventId') eventId: string
  ) {
    await this.assertEnabled(request, workId);
    return ok(request, await this.facts.removeEvent(workId, request.author.id, factId, eventId));
  }
}
