import {
  Body,
  Controller,
  Get,
  Inject,
  NotFoundException,
  Param,
  Patch,
  Query,
  Req,
  UseGuards
} from '@nestjs/common';
import type { z } from 'zod';
import {
  chapterBatchRequestSchema,
  chapterMetaPatchRequestSchema,
  chapterSearchQuerySchema
} from '@storyforge/contracts';
import { CsrfGuard } from '../auth/csrf.guard';
import { SessionGuard } from '../auth/session.guard';
import { ok, type AuthenticatedRequest } from '../common/http';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { env } from '../config/env';
import { RuntimeFlagsService } from '../runtime-flags/runtime-flags.service';
import { ChapterNavigationService } from './chapter-navigation.service';
import { ChapterSearchService } from './chapter-search.service';
import { ChapterBatchService } from './chapter-batch.service';
import { ChapterContextService } from './chapter-context.service';

export const CHAPTER_NAV_DISABLED = 'CHAPTER_NAV_DISABLED';
export const CHAPTER_NAV_SEARCH_DISABLED = 'CHAPTER_NAV_SEARCH_DISABLED';
export const CHAPTER_NAV_BATCH_DISABLED = 'CHAPTER_NAV_BATCH_DISABLED';
export const CHAPTER_NAV_LINKAGE_DISABLED = 'CHAPTER_NAV_LINKAGE_DISABLED';

type ChapterBatchRequest = z.infer<typeof chapterBatchRequestSchema>;
type ChapterMetaPatchRequest = z.infer<typeof chapterMetaPatchRequestSchema>;
type ChapterSearchQuery = z.infer<typeof chapterSearchQuerySchema>;

function assertEnabled(enabled: boolean, code: string, message: string): void {
  if (!enabled) throw new NotFoundException({ code, message });
}

// W21 章节导航接口（章节导航强化设计 §二 §四 §五 §六 §七）。
// 四个切片各自由一个开关控制，默认关闭时端点 404；既有 /tree 与章节保存路径不变。
// 批次 2（灰度计划 §三）：AGGREGATE / SEARCH / LINKAGE 三个只读开关改走 runtimeFlags.isEnabled；
// CHAPTER_NAV_BATCH 属批次 3 写路径，本阶段仍为 env 直读。
@Controller('works/:workId')
@UseGuards(SessionGuard)
export class ChapterNavigationController {
  constructor(
    @Inject(ChapterNavigationService) private readonly navigation: ChapterNavigationService,
    @Inject(ChapterSearchService) private readonly search: ChapterSearchService,
    @Inject(ChapterBatchService) private readonly batch: ChapterBatchService,
    @Inject(ChapterContextService) private readonly context: ChapterContextService,
    @Inject(RuntimeFlagsService) private readonly runtimeFlags: RuntimeFlagsService
  ) {}

  /** 运行态开关判断（RUNTIME_FLAGS_ENABLED=false 时等价 env 直读） */
  private async assertFlagEnabled(
    flagKey: string,
    code: string,
    message: string,
    request: AuthenticatedRequest,
    workId: string
  ): Promise<void> {
    const enabled = await this.runtimeFlags.isEnabled(flagKey, {
      authorId: request.author.id,
      workId
    });
    assertEnabled(enabled, code, message);
  }

  @Get('navigation')
  async workNavigation(@Req() request: AuthenticatedRequest, @Param('workId') workId: string) {
    await this.assertFlagEnabled('CHAPTER_NAV_AGGREGATE', CHAPTER_NAV_DISABLED, '章节导航健康度未开启', request, workId);
    return ok(request, await this.navigation.navigation(request.author.id, workId));
  }

  @Patch('chapters/batch')
  @UseGuards(CsrfGuard)
  async batchChapters(
    @Req() request: AuthenticatedRequest,
    @Param('workId') workId: string,
    @Body(new ZodValidationPipe(chapterBatchRequestSchema)) input: ChapterBatchRequest
  ) {
    assertEnabled(env.CHAPTER_NAV_BATCH, CHAPTER_NAV_BATCH_DISABLED, '章节批量操作未开启');
    return ok(request, await this.batch.execute(request.author.id, workId, input));
  }

  @Get('search')
  async searchChapters(
    @Req() request: AuthenticatedRequest,
    @Param('workId') workId: string,
    @Query(new ZodValidationPipe(chapterSearchQuerySchema)) query: ChapterSearchQuery
  ) {
    await this.assertFlagEnabled('CHAPTER_NAV_SEARCH', CHAPTER_NAV_SEARCH_DISABLED, '章节检索未开启', request, workId);
    return ok(request, await this.search.search(request.author.id, workId, query.q, query.limit));
  }

  @Patch('chapters/:chapterId/meta')
  @UseGuards(CsrfGuard)
  async updateChapterMeta(
    @Req() request: AuthenticatedRequest,
    @Param('workId') workId: string,
    @Param('chapterId') chapterId: string,
    @Body(new ZodValidationPipe(chapterMetaPatchRequestSchema)) input: ChapterMetaPatchRequest
  ) {
    await this.assertFlagEnabled('CHAPTER_NAV_AGGREGATE', CHAPTER_NAV_DISABLED, '章节导航健康度未开启', request, workId);
    return ok(request, await this.navigation.updateMeta(request.author.id, workId, chapterId, input));
  }

  @Get('chapters/:chapterId/context')
  async chapterContext(
    @Req() request: AuthenticatedRequest,
    @Param('workId') workId: string,
    @Param('chapterId') chapterId: string
  ) {
    await this.assertFlagEnabled('CHAPTER_NAV_LINKAGE', CHAPTER_NAV_LINKAGE_DISABLED, '章节跨模块联动未开启', request, workId);
    return ok(request, await this.context.context(request.author.id, workId, chapterId));
  }
}
