import { Controller, Get, HttpCode, HttpStatus, Inject, NotFoundException, Param, Post, Req, UseGuards } from '@nestjs/common';
import { SessionGuard } from '../auth/session.guard';
import { CsrfGuard } from '../auth/csrf.guard';
import { ok, type AuthenticatedRequest } from '../common/http';
import { RuntimeFlagsService } from '../runtime-flags/runtime-flags.service';
import { CHARACTER_MAP_DISABLED, CharacterMapService } from './character-map.service';

/**
 * M4-T8 AI 建图：角色关系图谱自动生成接口层。
 * 路由体系（均挂 SessionGuard，写操作额外 CsrfGuard）：
 * - POST /works/:workId/character-map/generate    发起 AI 建图（入队，202 返回 aiTaskId）
 * - GET  /works/:workId/character-map/tasks/:taskId  查询建图任务状态
 * 建图落点：character_relation（origin='ai'），仅基于已入库角色生成关系边。
 *
 * 开关：CHARACTER_MAP（默认关闭）关闭时两端点 404 `CHARACTER_MAP_DISABLED`；
 * 只控能力可见性，装配逻辑（真实 Provider / 未配凭据回落 Mock）不受影响。
 */
@Controller()
@UseGuards(SessionGuard)
export class CharacterMapController {
  constructor(
    @Inject(CharacterMapService) private readonly mapService: CharacterMapService,
    @Inject(RuntimeFlagsService) private readonly runtimeFlags: RuntimeFlagsService
  ) {}

  /** 能力门禁：作品上下文 + 作者双约束（灰度按作品 / 白名单作者） */
  private async assertEnabled(request: AuthenticatedRequest, workId: string): Promise<void> {
    const enabled = await this.runtimeFlags.isEnabled('CHARACTER_MAP', {
      authorId: request.author.id,
      workId
    });
    if (!enabled) {
      throw new NotFoundException({ code: CHARACTER_MAP_DISABLED, message: 'AI 建图功能未开启' });
    }
  }

  // ── 发起 AI 建图 ──

  @Post('works/:workId/character-map/generate')
  @HttpCode(HttpStatus.ACCEPTED)
  @UseGuards(CsrfGuard)
  async generate(@Req() request: AuthenticatedRequest, @Param('workId') workId: string) {
    await this.assertEnabled(request, workId);
    return ok(request, await this.mapService.generate(request.author.id, workId));
  }

  // ── 查询建图任务状态 ──

  @Get('works/:workId/character-map/tasks/:taskId')
  async getTask(
    @Req() request: AuthenticatedRequest,
    @Param('workId') workId: string,
    @Param('taskId') taskId: string
  ) {
    await this.assertEnabled(request, workId);
    return ok(request, await this.mapService.getTask(request.author.id, workId, taskId));
  }
}
