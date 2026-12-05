// M3c-5 知识库增强 · T05 标签建议端点 + T07 建议服务与端点
// 依据：docs/04-功能交付档案/M3c-5-知识库增强/02-技术方案.md §4
//       docs/01-产品与设计/知识库强化设计.md §4.5
//
// 职责（L3 接口层）：
//  - POST /knowledge/entries/batch/tags/suggest            批量建议作业入队（返回 { job_id, status }）
//  - GET  /knowledge/entries/:entryId/tags/suggestions     读取建议（默认 pending）
//  - POST /knowledge/entries/:entryId/tags/suggest         手动建议（默认不写库；apply_prefill 预填）
//  - POST /knowledge/entries/:entryId/tags/suggestions/decide  采纳 / 忽略（幂等）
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
  knowledgeTagSuggestRequestSchema,
  knowledgeTagSuggestResponseSchema,
  knowledgeTagSuggestionDecideRequestSchema,
  knowledgeTagSuggestionDecideResponseSchema,
  knowledgeTagSuggestionListQuerySchema
} from '@storyforge/contracts';
import type {
  KnowledgeTagSuggestBatchRequest,
  KnowledgeTagSuggestRequest,
  KnowledgeTagSuggestionDecideRequest,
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

  // ── 手动建议（T07） ──

  /**
   * POST /knowledge/entries/:entryId/tags/suggest
   *
   * 默认只返回不写库；`apply_prefill=true` 时把置信度 ≥0.8 的受控词写入条目标签
   * （追加，不覆盖已有标签）。同一作者每分钟最多 10 次，超出 429。
   */
  @Post('entries/:entryId/tags/suggest')
  @HttpCode(HttpStatus.OK)
  @UseGuards(CsrfGuard)
  async suggest(
    @Req() request: AuthenticatedRequest,
    @Param('entryId') entryId: string,
    @Body(new ZodValidationPipe(knowledgeTagSuggestRequestSchema))
    body: KnowledgeTagSuggestRequest
  ) {
    this.assertEnabled();
    const { apply_prefill } = body;
    const data = await this.suggestions.suggestForEntry(request.author.id, entryId, {
      applyPrefill: apply_prefill ?? false
    });
    return ok(request, knowledgeTagSuggestResponseSchema.parse(data));
  }

  // ── 采纳 / 忽略（T07） ──

  /**
   * POST /knowledge/entries/:entryId/tags/suggestions/decide
   *
   * 同一 (id, action) 重复调用幂等（记 already_decided）；反向操作 409。
   * 采纳时按建议名建标签并写关联，并刷新 search_text。
   */
  @Post('entries/:entryId/tags/suggestions/decide')
  @HttpCode(HttpStatus.OK)
  @UseGuards(CsrfGuard)
  async decide(
    @Req() request: AuthenticatedRequest,
    @Param('entryId') entryId: string,
    @Body(new ZodValidationPipe(knowledgeTagSuggestionDecideRequestSchema))
    body: KnowledgeTagSuggestionDecideRequest
  ) {
    this.assertEnabled();
    const data = await this.suggestions.decideSuggestions(request.author.id, entryId, {
      ids: body.ids,
      action: body.action
    });
    return ok(request, knowledgeTagSuggestionDecideResponseSchema.parse(data));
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
