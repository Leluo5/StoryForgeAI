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
import { RuntimeFlagsService } from '../runtime-flags/runtime-flags.service';
import { PLOT_READER_FEEDBACK_DISABLED, ReaderFeedbackService } from './reader-feedback.service';

// M3c-6 T22 读者反馈接口（读者反馈闭环设计 §5.2）：
//   GET    /works/:workId/reader-signals           关联列表（章节区间 / 信号 / 条目过滤）
//   POST   /works/:workId/reader-signals           新建关联
//   GET    /works/:workId/reader-signals/summary   按章汇总与 R-01–R-03 洞察
//   PATCH  /works/:workId/reader-signals/:linkId   改区间 / 信号 / 数值 / 备注
//   DELETE /works/:workId/reader-signals/:linkId   删除关联（不删知识库条目）
// 路由顺序：summary 静态段先于 :linkId（RF-16）。开关 PLOT_READER_FEEDBACK 默认关（G6）。
// 批次 3（灰度计划 §三）：改走运行态开关，按「作者 + 作品」双约束解析，错误码与响应形状不变。

type ListQuery = z.infer<typeof readerFeedbackListQuerySchema>;
type SummaryQuery = z.infer<typeof readerFeedbackSummaryQuerySchema>;
type CreateBody = z.infer<typeof createReaderFeedbackLinkRequestSchema>;
type UpdateBody = z.infer<typeof updateReaderFeedbackLinkRequestSchema>;

@Controller('works/:workId/reader-signals')
@UseGuards(SessionGuard)
export class ReaderFeedbackController {
  constructor(
    @Inject(ReaderFeedbackService) private readonly feedback: ReaderFeedbackService,
    @Inject(RuntimeFlagsService) private readonly runtimeFlags: RuntimeFlagsService
  ) {}

  /** 运行态开关判断（RUNTIME_FLAGS_ENABLED=false 时等价 env 直读） */
  private async assertEnabled(request: AuthenticatedRequest, workId: string): Promise<void> {
    const enabled = await this.runtimeFlags.isEnabled('PLOT_READER_FEEDBACK', {
      authorId: request.author.id,
      workId
    });
    if (!enabled) {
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
    await this.assertEnabled(request, workId);
    return ok(request, await this.feedback.summary(request.author.id, workId, query));
  }

  @Get()
  async list(
    @Req() request: AuthenticatedRequest,
    @Param('workId') workId: string,
    @Query(new ZodValidationPipe(readerFeedbackListQuerySchema)) query: ListQuery
  ) {
    await this.assertEnabled(request, workId);
    return ok(request, await this.feedback.list(request.author.id, workId, query));
  }

  @Post()
  @UseGuards(CsrfGuard)
  async create(
    @Req() request: AuthenticatedRequest,
    @Param('workId') workId: string,
    @Body(new ZodValidationPipe(createReaderFeedbackLinkRequestSchema)) body: CreateBody
  ) {
    await this.assertEnabled(request, workId);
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
    await this.assertEnabled(request, workId);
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
    await this.assertEnabled(request, workId);
    return ok(request, await this.feedback.remove(request.author.id, workId, linkId));
  }
}
