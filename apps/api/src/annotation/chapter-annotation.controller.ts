import { Controller, Get, Inject, Param, Query, Req, UseGuards } from '@nestjs/common';
import type { z } from 'zod';
import { chapterAnnotationsQuerySchema } from '@storyforge/contracts';
import { SessionGuard } from '../auth/session.guard';
import { ok, type AuthenticatedRequest } from '../common/http';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { ChapterAnnotationService } from './chapter-annotation.service';

type ChapterAnnotationsQuery = z.infer<typeof chapterAnnotationsQuerySchema>;

// M-Ed-6 T03 本章批注聚合端点（设计 02 §4.1）
// GET /works/:workId/chapters/:chapterId/annotations?kinds=&state=&includeResolved=
// 无后端开关：灰度靠前端白名单；只读、需登录、跨作品 404。
@Controller('works/:workId/chapters/:chapterId')
@UseGuards(SessionGuard)
export class ChapterAnnotationController {
  constructor(@Inject(ChapterAnnotationService) private readonly annotations: ChapterAnnotationService) {}

  @Get('annotations')
  async list(
    @Req() request: AuthenticatedRequest,
    @Param('workId') workId: string,
    @Param('chapterId') chapterId: string,
    @Query(new ZodValidationPipe(chapterAnnotationsQuerySchema)) query: ChapterAnnotationsQuery
  ) {
    return ok(request, await this.annotations.annotations(request.author.id, workId, chapterId, query));
  }
}
