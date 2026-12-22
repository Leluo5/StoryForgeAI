// 知识上下文 ContextPort 端点（接口契约 §5.7.1，L3 接口层）
// 职责：参数校验 + service 透传；调用方为「① 服务端编排（主路径）② 前端可选预览 ③ 评测/调试」。
// 边界：不写库、不做业务判断；软失败（子图/召回）由 service 置空对应块并通过 meta.partial_errors 暴露。
import { Body, Controller, HttpCode, HttpStatus, Inject, Post, Req, Res, UseGuards } from '@nestjs/common';
import type { Response } from 'express';
import type { KnowledgeContextRequest } from '@storyforge/contracts';
import { knowledgeContextRequestSchema } from '@storyforge/contracts';
import { SessionGuard } from '../auth/session.guard';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { ok, type AuthenticatedRequest } from '../common/http';
import { KnowledgeContextService } from './knowledge-context.service';
import { knowledgeContextRetryAfterSeconds } from './knowledge-context-rate-limit';

/**
 * 知识上下文接口（SessionGuard），前缀 /api/v1/knowledge：
 * - POST /context   组装知识上下文（只读；写入路径由服务端编排进程内调用同一 service）
 * - 作者级限流命中 429 时补 `Retry-After` 头（响应体 details.retry_after_seconds 同值）
 */
@Controller('knowledge')
@UseGuards(SessionGuard)
export class KnowledgeContextController {
  constructor(@Inject(KnowledgeContextService) private readonly context: KnowledgeContextService) {}

  @Post('context')
  @HttpCode(HttpStatus.OK)
  async assemble(
    @Req() request: AuthenticatedRequest,
    @Body(new ZodValidationPipe(knowledgeContextRequestSchema)) body: KnowledgeContextRequest,
    @Res({ passthrough: true }) response: Response
  ) {
    try {
      return ok(request, await this.context.assemble(request.author.id, body));
    } catch (error) {
      const retryAfterSeconds = knowledgeContextRetryAfterSeconds(error);
      if (retryAfterSeconds !== null) response.setHeader('Retry-After', String(retryAfterSeconds));
      throw error;
    }
  }
}
