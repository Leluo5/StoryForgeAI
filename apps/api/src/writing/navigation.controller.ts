import { Controller, Get, Inject, NotFoundException, Param, Req, UseGuards } from '@nestjs/common';
import { SessionGuard } from '../auth/session.guard';
import { ok, type AuthenticatedRequest } from '../common/http';
import { env } from '../config/env';
import { CHAPTER_NAV_AGGREGATE_DISABLED, NavigationService } from './navigation.service';

// M3c-9 T01 章节导航聚合接口（章节导航强化设计 §2.2 / 技术方案 §四）：
//   GET /works/:workId/navigation  卷/章两级导航、状态簇、字数/目标、未处理计数
// 只读聚合，不写审计、不推进版本；开关 CHAPTER_NAV_AGGREGATE 默认关，关闭时 404，
// 左栏回退既有 /tree（响应不变）。
@Controller('works/:workId')
@UseGuards(SessionGuard)
export class NavigationController {
  constructor(@Inject(NavigationService) private readonly service: NavigationService) {}

  private assertEnabled(): void {
    if (!env.CHAPTER_NAV_AGGREGATE) {
      throw new NotFoundException({
        code: CHAPTER_NAV_AGGREGATE_DISABLED,
        message: '章节导航聚合功能未开启'
      });
    }
  }

  @Get('navigation')
  async navigation(@Req() request: AuthenticatedRequest, @Param('workId') workId: string) {
    this.assertEnabled();
    return ok(request, await this.service.getNavigation(request.author.id, workId));
  }
}
