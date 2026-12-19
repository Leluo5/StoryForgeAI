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
  createReaderFeedbackLinkRequestSchema,
  readerFeedbackListQuerySchema,
  readerFeedbackSummaryQuerySchema,
  updateReaderFeedbackLinkRequestSchema
} from '@storyforge/contracts';
import { CsrfGuard } from '../auth/csrf.guard';
import { SessionGuard } from '../auth/session.guard';
import { ok, type AuthenticatedRequest } from '../common/http';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { isPlotFeatureEnabled } from './plot-flag';
import { PLOT_READER_FEEDBACK_DISABLED, ReaderFeedbackService } from './reader-feedback.service';

// M3c-6 T22 读者反馈接口（读者反馈闭环设计 §5.2）：
//   GET    /works/:workId/reader-signals           关联列表（章节区间 / 信号 / 条目过滤）
//   POST   /works/:workId/reader-signals           新建关联
//   GET    /works/:workId/reader-signals/summary   按章汇总与 R-01–R-03 洞察
//   PATCH  /works/:workId/reader-signals/:linkId   改区间 / 信号 / 数值 / 备注
//   DELETE /works/:workId/reader-signals/:linkId   删除关联（不删知识库条目）
// 路由顺序：summary 静态段先于 :linkId（RF-16）。开关 PLOT_READER_FEEDBACK 默认关（G6）；
// 全局关闭时 PLOT_GRAY_AUTHOR_IDS 命中的作者仍可用（见 plot-flag.ts）。

type ListQuery = z.infer<typeof readerFeedbackListQuerySchema>;
type SummaryQuery = z.infer<typeof readerFeedbackSummaryQuerySchema>;
type CreateBody = z.infer<typeof createReaderFeedbackLinkRequestSchema>;
type UpdateBody = z.infer<typeof updateReaderFeedbackLinkRequestSchema>;

@Controller('works/:workId/reader-signals')
@UseGuards(SessionGuard)
export class ReaderFeedbackController {
  constructor(@Inject(ReaderFeedbackService) private readonly feedback: ReaderFeedbackService) {}

  private assertEnabled(authorId: string): void {
    if (!isPlotFeatureEnabled('PLOT_READER_FEEDBACK', authorId)) {
      throw new NotFoundException({
        code: PLOT_READER_FEEDBACK_DISABLED,
        message: '读者反馈功能未开启'
      });
    }
  }

  @Get('summary')
  async summary(
    @Req() request: AuthenticatedRequest,
    @Param('workId') workId: string,
    @Query(new ZodValidationPipe(readerFeedbackSummaryQuerySchema)) query: SummaryQuery
  ) {
    this.assertEnabled(request.author.id);
    return ok(request, await this.feedback.summary(request.author.id, workId, query));
  }

  @Get()
  async list(
    @Req() request: AuthenticatedRequest,
    @Param('workId') workId: string,
    @Query(new ZodValidationPipe(readerFeedbackListQuerySchema)) query: ListQuery
  ) {
    this.assertEnabled(request.author.id);
    return ok(request, await this.feedback.list(request.author.id, workId, query));
  }

  @Post()
  @UseGuards(CsrfGuard)
  async create(
    @Req() request: AuthenticatedRequest,
    @Param('workId') workId: string,
    @Body(new ZodValidationPipe(createReaderFeedbackLinkRequestSchema)) body: CreateBody
  ) {
    this.assertEnabled(request.author.id);
    return ok(request, await this.feedback.create(request.author.id, workId, body));
  }

  @Patch(':linkId')
  @UseGuards(CsrfGuard)
  async update(
    @Req() request: AuthenticatedRequest,
    @Param('workId') workId: string,
    @Param('linkId') linkId: string,
    @Body(new ZodValidationPipe(updateReaderFeedbackLinkRequestSchema)) body: UpdateBody
  ) {
    this.assertEnabled(request.author.id);
    return ok(request, await this.feedback.update(request.author.id, workId, linkId, body));
  }

  @Delete(':linkId')
  @HttpCode(HttpStatus.OK)
  @UseGuards(CsrfGuard)
  async remove(
    @Req() request: AuthenticatedRequest,
    @Param('workId') workId: string,
    @Param('linkId') linkId: string
  ) {
    this.assertEnabled(request.author.id);
    return ok(request, await this.feedback.remove(request.author.id, workId, linkId));
  }
}
