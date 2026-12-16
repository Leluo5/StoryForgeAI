import type { ChapterNavSearchQuery } from '@storyforge/contracts';
import { chapterNavSearchQuerySchema } from '@storyforge/contracts';
import { Controller, Get, Inject, NotFoundException, Param, Query, Req, UseGuards } from '@nestjs/common';
import { SessionGuard } from '../auth/session.guard';
import { ok, type AuthenticatedRequest } from '../common/http';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { env } from '../config/env';
import { CHAPTER_NAV_SEARCH_DISABLED, ChapterSearchService } from './chapter-search.service';

// M3c-9 T04 正文检索接口（章节导航强化设计 §四 / 技术方案 §三/§四）：
//   GET /works/:workId/search?q=&limit=50  返回「章节标题 / 正文命中」两组命中（id/标题/片段/偏移）
// 只读查询，不触发索引重建；标题本地过滤与 Ctrl+G 跳章属前端，不经此端点。
// 开关 CHAPTER_NAV_SEARCH 默认关：关闭时 404 CHAPTER_NAV_SEARCH_DISABLED，旧路径不变。
// 路由：/search 与 /tree 同级，静态段注册在 chapters/:chapterId 之前（见 writing.module.ts 顺序）。
@Controller('works/:workId')
@UseGuards(SessionGuard)
export class ChapterSearchController {
  constructor(@Inject(ChapterSearchService) private readonly service: ChapterSearchService) {}

  private assertEnabled(): void {
    if (!env.CHAPTER_NAV_SEARCH) {
      throw new NotFoundException({
        code: CHAPTER_NAV_SEARCH_DISABLED,
        message: '章节正文检索功能未开启'
      });
    }
  }

  @Get('search')
  async search(
    @Req() request: AuthenticatedRequest,
    @Param('workId') workId: string,
    @Query(new ZodValidationPipe(chapterNavSearchQuerySchema)) query: ChapterNavSearchQuery
  ) {
    this.assertEnabled();
    return ok(request, await this.service.search(request.author.id, workId, query));
  }
}
