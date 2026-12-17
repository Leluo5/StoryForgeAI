// M-Ed-6 T04 正文知识引用写入端点（设计 02 §2.3 / §五）
// 路由：
//   POST /works/:workId/chapters/:chapterId/knowledge-citations   创建（新建 201 / 幂等更新 200）
//   POST /works/:workId/knowledge-citations/:citationId/rebind    重挂（同章，200；跨章 409）
// 统一：SessionGuard + 写操作 CsrfGuard + ZodValidationPipe + ok()；跨作品 404。
// 无后端开关：灰度靠白名单；写路径只由用户显式操作触发（AI 不自动写引用）。
import {
  Body,
  Controller,
  HttpCode,
  HttpStatus,
  Inject,
  Param,
  Post,
  Req,
  Res,
  UseGuards
} from '@nestjs/common';
import type { Response } from 'express';
import {
  knowledgeCitationCreateRequestSchema,
  knowledgeCitationRebindRequestSchema
} from '@storyforge/contracts';
import type {
  KnowledgeCitationCreateRequest,
  KnowledgeCitationRebindRequest
} from '@storyforge/contracts';
import { SessionGuard } from '../auth/session.guard';
import { CsrfGuard } from '../auth/csrf.guard';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { ok, type AuthenticatedRequest } from '../common/http';
import { KnowledgeCitationsService } from './citations.service';

@Controller('works/:workId')
@UseGuards(SessionGuard)
export class KnowledgeCitationsController {
  constructor(@Inject(KnowledgeCitationsService) private readonly citations: KnowledgeCitationsService) {}

  // ── 创建引用（幂等） ──

  @Post('chapters/:chapterId/knowledge-citations')
  @UseGuards(CsrfGuard)
  async createCitation(
    @Req() request: AuthenticatedRequest,
    @Param('workId') workId: string,
    @Param('chapterId') chapterId: string,
    @Body(new ZodValidationPipe(knowledgeCitationCreateRequestSchema)) input: KnowledgeCitationCreateRequest,
    @Res({ passthrough: true }) response: Response
  ) {
    const result = await this.citations.create(request.author.id, workId, chapterId, input);
    response.status(result.created ? HttpStatus.CREATED : HttpStatus.OK);
    return ok(request, result);
  }

  // ── 重挂（仅同章） ──

  @Post('knowledge-citations/:citationId/rebind')
  @HttpCode(HttpStatus.OK)
  @UseGuards(CsrfGuard)
  async rebindCitation(
    @Req() request: AuthenticatedRequest,
    @Param('workId') workId: string,
    @Param('citationId') citationId: string,
    @Body(new ZodValidationPipe(knowledgeCitationRebindRequestSchema)) input: KnowledgeCitationRebindRequest
  ) {
    return ok(request, await this.citations.rebind(request.author.id, workId, citationId, input));
  }
}
