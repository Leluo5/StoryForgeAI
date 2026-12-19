// W18 T01/T02 合并建议接口（知识库强化设计-P1P2 §2.2）
//   GET  /knowledge/merge-suggestions             列出建议（默认 pending，可按状态过滤）
//   POST /knowledge/merge-suggestions/scan        投递相似度任务（kind=merge_scan，支持 dry_run）
//   POST /knowledge/merge-suggestions/:id/accept  接受建议 → 合并（来源标签/引用/关联迁移，可撤销）
//   POST /knowledge/merge-suggestions/:id/ignore  忽略建议
// 开关 KNOWLEDGE_MERGE_SUGGESTIONS 默认关：关闭时全部端点 404，既有知识库路径不受影响。
// 批次 3（灰度计划 §三）：改走运行态开关（作者维度，合并建议属作者知识库、不绑定作品），错误码不变。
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
  Query,
  Req,
  UseGuards
} from '@nestjs/common';
import { z } from 'zod';
import {
  knowledgeMergeSuggestionListQuerySchema,
  knowledgeMergeSuggestionScanRequestSchema
} from '@storyforge/contracts';
import { CsrfGuard } from '../auth/csrf.guard';
import { SessionGuard } from '../auth/session.guard';
import { ok, type AuthenticatedRequest } from '../common/http';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { RuntimeFlagsService } from '../runtime-flags/runtime-flags.service';
import {
  KNOWLEDGE_MERGE_DISABLED,
  KnowledgeMergeSuggestionsService
} from './merge-suggestions.service';
import { KnowledgeMergeActionsService } from './merge-actions.service';

type MergeSuggestionListQuery = z.infer<typeof knowledgeMergeSuggestionListQuerySchema>;
type MergeSuggestionScanRequest = z.infer<typeof knowledgeMergeSuggestionScanRequestSchema>;

@Controller('knowledge/merge-suggestions')
@UseGuards(SessionGuard)
export class KnowledgeMergeSuggestionsController {
  constructor(
    @Inject(KnowledgeMergeSuggestionsService)
    private readonly service: KnowledgeMergeSuggestionsService,
    @Inject(KnowledgeMergeActionsService)
    private readonly actions: KnowledgeMergeActionsService,
    @Inject(RuntimeFlagsService) private readonly runtimeFlags: RuntimeFlagsService
  ) {}

  /** 运行态开关判断（RUNTIME_FLAGS_ENABLED=false 时等价 env 直读） */
  private async assertEnabled(request: AuthenticatedRequest): Promise<void> {
    const enabled = await this.runtimeFlags.isEnabled('KNOWLEDGE_MERGE_SUGGESTIONS', {
      authorId: request.author.id
    });
    if (!enabled) {
      throw new NotFoundException({
        code: KNOWLEDGE_MERGE_DISABLED,
        message: '知识库合并建议功能未开启'
      });
    }
  }

  @Get()
  async list(
    @Req() request: AuthenticatedRequest,
    @Query(new ZodValidationPipe(knowledgeMergeSuggestionListQuerySchema))
    query: MergeSuggestionListQuery
  ) {
    await this.assertEnabled(request);
    return ok(request, await this.service.list(request.author.id, query));
  }

  @Post('scan')
  @UseGuards(CsrfGuard)
  @HttpCode(HttpStatus.ACCEPTED)
  async scan(
    @Req() request: AuthenticatedRequest,
    @Body(new ZodValidationPipe(knowledgeMergeSuggestionScanRequestSchema))
    body: MergeSuggestionScanRequest
  ) {
    await this.assertEnabled(request);
    const jobId = await this.service.enqueueScan(request.author.id, body.dry_run ?? false);
    return ok(request, { job_id: jobId });
  }

  // ── W18 T02 接受 / 忽略 ──

  @Post(':id/accept')
  @UseGuards(CsrfGuard)
  @HttpCode(HttpStatus.OK)
  async accept(@Req() request: AuthenticatedRequest, @Param('id') id: string) {
    await this.assertEnabled(request);
    return ok(request, await this.actions.accept(request.author.id, id));
  }

  @Post(':id/ignore')
  @UseGuards(CsrfGuard)
  @HttpCode(HttpStatus.OK)
  async ignore(@Req() request: AuthenticatedRequest, @Param('id') id: string) {
    await this.assertEnabled(request);
    return ok(request, await this.actions.ignore(request.author.id, id));
  }
}
