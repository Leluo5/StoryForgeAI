import type { ChapterNavBatchRequest } from '@storyforge/contracts';
import { chapterNavBatchRequestSchema } from '@storyforge/contracts';
import { Body, Controller, Inject, NotFoundException, Param, Patch, Req, UseGuards } from '@nestjs/common';
import { CsrfGuard } from '../auth/csrf.guard';
import { SessionGuard } from '../auth/session.guard';
import { ok, type AuthenticatedRequest } from '../common/http';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { env } from '../config/env';
import { CHAPTER_NAV_BATCH_DISABLED, ChapterBatchService } from './chapter-batch.service';

// M3c-9 T05 批量结构操作接口（章节导航强化设计 §五 / 技术方案 §三/§四）：
//   PATCH /works/:workId/chapters/batch
//     move_to_volume / rename_sequential / split_volume / merge_chapters 四类动作
// 单请求事务、全成或全败；与既有单章 PATCH /chapters/:chapterId 并存（单章走旧端点）。
// 开关 CHAPTER_NAV_BATCH 默认关：关闭时 404 CHAPTER_NAV_BATCH_DISABLED，旧路径不变。
// 路由注意：本控制器的静态段 chapters/batch 必须注册在 StructureController 的
// chapters/:chapterId 之前（见 writing.module.ts 控制器顺序），否则会被动态段吃掉。
@Controller('works/:workId')
@UseGuards(SessionGuard)
export class ChapterBatchController {
  constructor(@Inject(ChapterBatchService) private readonly service: ChapterBatchService) {}

  private assertEnabled(): void {
    if (!env.CHAPTER_NAV_BATCH) {
      throw new NotFoundException({
        code: CHAPTER_NAV_BATCH_DISABLED,
        message: '章节批量操作功能未开启'
      });
    }
  }

  @Patch('chapters/batch')
  @UseGuards(CsrfGuard)
  async batch(
    @Req() request: AuthenticatedRequest,
    @Param('workId') workId: string,
    @Body(new ZodValidationPipe(chapterNavBatchRequestSchema)) input: ChapterNavBatchRequest
  ) {
    this.assertEnabled();
    return ok(request, await this.service.execute(request.author.id, workId, input));
  }
}
