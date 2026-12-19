import { Controller, Get, Inject, NotFoundException, Param, Query, Req, UseGuards } from '@nestjs/common';
import { z } from 'zod';
import { timelineQuerySchema } from '@storyforge/contracts';
import { SessionGuard } from '../auth/session.guard';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { ok, type AuthenticatedRequest } from '../common/http';
import { RuntimeFlagsService } from '../runtime-flags/runtime-flags.service';
import { TimelineService } from './timeline.service';

// W25a F2 §2.9 时间线接口层（设计 §3.3）：只读，不提供编辑与拖拽。
// 开关：PLOT_TIMELINE 关闭时端点返回 404（剧情强化设计 §〇 / M3c-11 补口），数据保留。
// 批次 2（灰度计划 §三）：改走 runtimeFlags.isEnabled；RUNTIME_FLAGS_ENABLED=false 时等价 env 直读。
export const PLOT_TIMELINE_DISABLED = 'PLOT_TIMELINE_DISABLED';

type TimelineQuery = z.infer<typeof timelineQuerySchema>;

@Controller()
@UseGuards(SessionGuard)
export class TimelineController {
  constructor(
    @Inject(TimelineService) private readonly timeline: TimelineService,
    @Inject(RuntimeFlagsService) private readonly runtimeFlags: RuntimeFlagsService
  ) {}

  private async assertEnabled(request: AuthenticatedRequest, workId: string): Promise<void> {
    const enabled = await this.runtimeFlags.isEnabled('PLOT_TIMELINE', {
      authorId: request.author.id,
      workId
    });
    if (!enabled) {
      throw new NotFoundException({
        code: PLOT_TIMELINE_DISABLED,
        message: '时间线功能未开启'
      });
    }
  }

  /** 故事时间线：章节 / 节点 / 关系 / 伏笔按章序排开 */
  @Get('works/:workId/timeline')
  async get(
    @Req() request: AuthenticatedRequest,
    @Param('workId') workId: string,
    @Query(new ZodValidationPipe(timelineQuerySchema)) query: TimelineQuery
  ) {
    await this.assertEnabled(request, workId);
    return ok(request, await this.timeline.get(workId, request.author.id, query));
  }
}
