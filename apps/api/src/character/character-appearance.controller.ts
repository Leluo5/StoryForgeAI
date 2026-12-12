import { Controller, Get, Inject, Param, Req, UseGuards } from '@nestjs/common';
import { SessionGuard } from '../auth/session.guard';
import { ok, type AuthenticatedRequest } from '../common/http';
import { CharacterAppearanceService } from './character-appearance.service';

// RA-4 T07 章节 cast 投影（技术方案 §3.4）。
// 只提供读取端点：出场写入复用 roleMarks / 锚点流程与流程 B，
// 不新增第三个手工入口（source=manual 走既有 roleMarks）。
@Controller()
@UseGuards(SessionGuard)
export class CharacterAppearanceController {
  constructor(
    @Inject(CharacterAppearanceService) private readonly appearances: CharacterAppearanceService
  ) {}

  @Get('works/:workId/chapters/:chapterId/cast')
  async cast(
    @Req() request: AuthenticatedRequest,
    @Param('workId') workId: string,
    @Param('chapterId') chapterId: string
  ) {
    return ok(request, await this.appearances.listCast(request.author.id, workId, chapterId));
  }
}
