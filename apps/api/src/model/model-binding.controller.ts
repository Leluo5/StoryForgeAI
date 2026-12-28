import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Inject,
  Param,
  Put,
  Query,
  Req,
  UseGuards
} from '@nestjs/common';
import type {
  ListModelBindingsQuery,
  UpsertModelBindingRequest
} from '@storyforge/contracts';
import {
  listModelBindingsQuerySchema,
  upsertModelBindingRequestSchema
} from '@storyforge/contracts';
import { SessionGuard } from '../auth/session.guard';
import { CsrfGuard } from '../auth/csrf.guard';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { ok, type AuthenticatedRequest } from '../common/http';
import { ModelBindingService } from './model-binding.service';
import { ModelResolutionService } from './model-resolution.service';
import { ModelLegacyReportService } from './model-legacy-report.service';

/**
 * 模型绑定（模型配置中心 P1）：作者级配置层级读写与生效解析。
 * 路由体系（均挂 SessionGuard，写操作额外 CsrfGuard）：
 * - GET    /ai-model-bindings                  查询绑定（scope/work_id/function_key/target_id 过滤 + 分页）
 * - PUT    /ai-model-bindings                  创建或更新绑定（幂等 upsert，按 scope 键位）
 * - DELETE /ai-model-bindings/:bindingId       解除绑定
 * - GET    /ai-model-bindings/effective        按上下文预览生效模型、来源与回退原因
 * - GET    /ai-model-bindings/legacy-report    旧模型值匹配情况与未匹配清单（P4，只读）
 */
@Controller()
@UseGuards(SessionGuard)
export class ModelBindingController {
  constructor(
    @Inject(ModelBindingService) private readonly bindingService: ModelBindingService,
    @Inject(ModelResolutionService) private readonly resolutionService: ModelResolutionService,
    @Inject(ModelLegacyReportService) private readonly legacyReportService: ModelLegacyReportService
  ) {}

  // ── 查询绑定 ──

  @Get('ai-model-bindings')
  async listBindings(
    @Req() request: AuthenticatedRequest,
    @Query(new ZodValidationPipe(listModelBindingsQuerySchema)) query: ListModelBindingsQuery
  ) {
    return ok(request, await this.bindingService.listBindings(request.author.id, query));
  }

  // ── 创建 / 更新绑定 ──

  @Put('ai-model-bindings')
  @UseGuards(CsrfGuard)
  async upsertBinding(
    @Req() request: AuthenticatedRequest,
    @Body(new ZodValidationPipe(upsertModelBindingRequestSchema)) input: UpsertModelBindingRequest
  ) {
    return ok(request, await this.bindingService.upsertModelBinding(request.author.id, input));
  }

  // ── 解除绑定 ──

  @Delete('ai-model-bindings/:bindingId')
  @HttpCode(HttpStatus.OK)
  @UseGuards(CsrfGuard)
  async deleteBinding(@Req() request: AuthenticatedRequest, @Param('bindingId') bindingId: string) {
    return ok(request, await this.bindingService.deleteBinding(request.author.id, bindingId));
  }

  // ── 生效模型预览 ──

  /**
   * 按上下文预览生效模型（§4.1）。查询参数决定解析入口：
   * - function_key + work_id：内置功能；
   * - agent_id：Agent 实例（可带 work_id 补充上下文）；
   * - workflow_id：工作流实例（可带 work_id 补充上下文）；
   * - knowledge_agent=true：知识库库务。
   */
  @Get('ai-model-bindings/effective')
  async effective(
    @Req() request: AuthenticatedRequest,
    @Query() query: {
      agent_id?: string;
      workflow_id?: string;
      function_key?: string;
      work_id?: string;
      knowledge_agent?: string;
    }
  ) {
    const { agent_id, workflow_id, function_key, work_id, knowledge_agent } = query;

    if (knowledge_agent === 'true' || knowledge_agent === '1') {
      return ok(request, await this.resolutionService.resolveKnowledgeAgent(request.author.id));
    }
    if (agent_id) {
      return ok(request, await this.resolutionService.resolveAgent(request.author.id, agent_id, work_id));
    }
    if (workflow_id) {
      return ok(request, await this.resolutionService.resolveWorkflow(request.author.id, workflow_id, work_id));
    }
    if (function_key && work_id) {
      return ok(request, await this.resolutionService.resolveBuiltIn(request.author.id, work_id, function_key));
    }
    if (work_id) {
      return ok(request, await this.resolutionService.resolveWork(request.author.id, work_id));
    }
    // 无明确上下文：作者全局默认（全局级 → 旧全局配置兜底）
    return ok(request, await this.resolutionService.resolveGlobal(request.author.id));
  }

  // ── 旧配置迁移报告（P4） ──

  /**
   * 返回当前作者的旧模型值匹配情况与未匹配清单（§5）。
   * 只读：无查询参数、不写库、不记审计；作者确认匹配项后再经绑定 upsert 创建新绑定。
   */
  @Get('ai-model-bindings/legacy-report')
  async legacyReport(@Req() request: AuthenticatedRequest) {
    return ok(request, await this.legacyReportService.buildLegacyReport(request.author.id));
  }
}
