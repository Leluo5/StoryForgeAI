// M3c-5 知识库增强 · T05 标签建议端点（骨架）
// 依据：docs/04-功能交付档案/M3c-5-知识库增强/02-技术方案.md §4
//       docs/01-产品与设计/知识库强化设计.md §4.5
//
// 职责（L3 接口层）：
//  - POST /knowledge/entries/batch/tags/suggest  批量建议作业入队（返回 { job_id, status }）
//  - GET  /knowledge/entries/:entryId/tags/suggestions  读取建议（默认 pending）
// 业务逻辑在 KnowledgeTagSuggestionService；本层只做开关、校验与视图编排。
// 作业状态/结果查询复用既有 GET /knowledge/jobs/:jobId（kind='tag_suggest'）。
import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Inject,
  Param,
  Post,
  Query,
  Req,
  ServiceUnavailableException,
  UseGuards
} from '@nestjs/common';
import {
  knowledgeTagSuggestBatchRequestSchema,
  knowledgeTagSuggestionListQuerySchema
} from '@storyforge/contracts';
import type {
  KnowledgeTagSuggestBatchRequest,
  KnowledgeTagSuggestionListQuery
} from '@storyforge/contracts';
import { SessionGuard } from '../auth/session.guard';
import { CsrfGuard } from '../auth/csrf.guard';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { ok, type AuthenticatedRequest } from '../common/http';
import { env } from '../config/env';
import { KnowledgeTagSuggestionService } from './tag-suggestion.service';

const TAG_V2_DISABLED = 'KNOWLEDGE_TAG_V2_DISABLED';

@Controller('knowledge')
@UseGuards(SessionGuard)
export class KnowledgeTagSuggestionsController {
  constructor(
    @Inject(KnowledgeTagSuggestionService)
    private readonly suggestions: KnowledgeTagSuggestionService
  ) {}

  // ── 批量建议作业（T05：入队；T07 接入真实建议生成） ──

  @Post('entries/batch/tags/suggest')
  @HttpCode(HttpStatus.ACCEPTED)
  @UseGuards(CsrfGuard)
  async batchSuggest(
    @Req() request: AuthenticatedRequest,
    @Body(new ZodValidationPipe(knowledgeTagSuggestBatchRequestSchema))
    body: KnowledgeTagSuggestBatchRequest
  ) {
    this.assertEnabled();
    const job = await this.suggestions.enqueueBatchSuggest(request.author.id, body.entry_ids);
    return ok(request, { job_id: job.id, status: job.status });
  }

  // ── 读取条目建议（默认 pending） ──

  @Get('entries/:entryId/tags/suggestions')
  @HttpCode(HttpStatus.OK)
  async listSuggestions(
    @Req() request: AuthenticatedRequest,
    @Param('entryId') entryId: string,
    @Query(new ZodValidationPipe(knowledgeTagSuggestionListQuerySchema))
    query: KnowledgeTagSuggestionListQuery
  ) {
    this.assertEnabled();
    return ok(
      request,
      await this.suggestions.listSuggestions(request.author.id, entryId, query.status ?? 'pending')
    );
  }

  /** 开关关闭时新端点统一 503，不影响旧标签/作业端点 */
  private assertEnabled(): void {
    if (!env.KNOWLEDGE_TAG_V2) {
      throw new ServiceUnavailableException({
        code: TAG_V2_DISABLED,
        message: '标签治理未启用'
      });
    }
  }
}
