// W18 T01 合并建议接口（知识库强化设计-P1P2 §2.2）
//   GET  /knowledge/merge-suggestions        列出建议（默认 pending，可按状态过滤）
//   POST /knowledge/merge-suggestions/scan   投递相似度任务（kind=merge_scan，支持 dry_run）
// 开关 KNOWLEDGE_MERGE_SUGGESTIONS 默认关：关闭时两端点 404，既有知识库路径不受影响。
import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Inject,
  NotFoundException,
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
import { env } from '../config/env';
import {
  KNOWLEDGE_MERGE_DISABLED,
  KnowledgeMergeSuggestionsService
} from './merge-suggestions.service';

type MergeSuggestionListQuery = z.infer<typeof knowledgeMergeSuggestionListQuerySchema>;
type MergeSuggestionScanRequest = z.infer<typeof knowledgeMergeSuggestionScanRequestSchema>;

@Controller('knowledge/merge-suggestions')
@UseGuards(SessionGuard)
export class KnowledgeMergeSuggestionsController {
  constructor(
    @Inject(KnowledgeMergeSuggestionsService)
    private readonly service: KnowledgeMergeSuggestionsService
  ) {}

  private assertEnabled(): void {
    if (!env.KNOWLEDGE_MERGE_SUGGESTIONS) {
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
    this.assertEnabled();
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
    this.assertEnabled();
    const jobId = await this.service.enqueueScan(request.author.id, body.dry_run ?? false);
    return ok(request, { job_id: jobId });
  }
}
