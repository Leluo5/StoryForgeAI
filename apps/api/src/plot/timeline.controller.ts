import { Controller, Get, Inject, Param, Query, Req, UseGuards } from '@nestjs/common';
import { z } from 'zod';
import { timelineQuerySchema } from '@storyforge/contracts';
import { SessionGuard } from '../auth/session.guard';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { ok, type AuthenticatedRequest } from '../common/http';
import { TimelineService } from './timeline.service';

// W25a F2 §2.9 时间线接口层（设计 §3.3）：只读，不提供编辑与拖拽。
type TimelineQuery = z.infer<typeof timelineQuerySchema>;

@Controller()
@UseGuards(SessionGuard)
export class TimelineController {
  constructor(@Inject(TimelineService) private readonly timeline: TimelineService) {}

  /** 故事时间线：章节 / 节点 / 关系 / 伏笔按章序排开 */
  @Get('works/:workId/timeline')
  async get(
    @Req() request: AuthenticatedRequest,
    @Param('workId') workId: string,
    @Query(new ZodValidationPipe(timelineQuerySchema)) query: TimelineQuery
  ) {
    return ok(request, await this.timeline.get(workId, request.author.id, query));
  }
}
