import { Controller, Get, Inject, Param, Req, UseGuards } from '@nestjs/common';
import { SessionGuard } from '../auth/session.guard';
import { ok, type AuthenticatedRequest } from '../common/http';
import { SelectionIndexService } from './selection-index.service';

// W22 选区菜单 P1/P2 · 设定词索引端点（设计 §3.2）
// GET /works/:workId/knowledge/index  知识条目 + 设定集合并索引（含标签）
// 人名索引 /works/:workId/characters/index 声明在 CharacterController 静态段
// （必须早于 characters/:characterId 注册，见 character.controller.ts）。
@Controller()
@UseGuards(SessionGuard)
export class SelectionIndexController {
  constructor(@Inject(SelectionIndexService) private readonly index: SelectionIndexService) {}

  @Get('works/:workId/knowledge/index')
  async knowledge(@Req() request: AuthenticatedRequest, @Param('workId') workId: string) {
    return ok(request, await this.index.knowledgeIndex(request.author.id, workId));
  }
}
