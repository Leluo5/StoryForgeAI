// M3c-5 T09 生成前知识注入端点（L3 接口层）
// 依据：docs/04-功能交付档案/M3c-5-知识库增强/02-技术方案.md §4、§5.4
// 职责：解析注入包供生成前确认条展示；开关关闭由 service 返回 503。
// 边界（L3 接口层）：只做参数校验与 service 透传，业务逻辑全在 KnowledgeInjectionService。
import { Controller, Get, HttpCode, HttpStatus, Inject, Param, Query, Req, UseGuards } from '@nestjs/common';
import type { KnowledgeInjectionQuery } from '@storyforge/contracts';
import { knowledgeInjectionQuerySchema } from '@storyforge/contracts';
import { SessionGuard } from '../auth/session.guard';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { ok, type AuthenticatedRequest } from '../common/http';
import { KnowledgeInjectionService } from './knowledge-injection.service';

/**
 * 知识注入接口（SessionGuard），前缀 /api/v1/works/:workId/knowledge：
 * - GET /injection?entry_ids=a,b,c   解析注入包（最多 8 条 / 4000 字，超限进 dropped）
 */
@Controller('works/:workId/knowledge')
@UseGuards(SessionGuard)
export class KnowledgeInjectionController {
  constructor(
    @Inject(KnowledgeInjectionService) private readonly injection: KnowledgeInjectionService
  ) {}

  @Get('injection')
  @HttpCode(HttpStatus.OK)
  async getInjection(
    @Req() request: AuthenticatedRequest,
    @Param('workId') workId: string,
    @Query(new ZodValidationPipe(knowledgeInjectionQuerySchema)) query: KnowledgeInjectionQuery
  ) {
    return ok(request, await this.injection.resolveInjection(request.author.id, workId, query.entry_ids));
  }
}
