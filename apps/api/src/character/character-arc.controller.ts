import {
  Body,
  Controller,
  Get,
  Inject,
  NotFoundException,
  Param,
  Patch,
  Post,
  Put,
  Query,
  Req,
  UseGuards
} from '@nestjs/common';
import { z } from 'zod';
import {
  characterArcCheckupQuerySchema,
  createCharacterArcRequestSchema,
  replaceCharacterArcStagesRequestSchema,
  updateCharacterArcRequestSchema
} from '@storyforge/contracts';
import { SessionGuard } from '../auth/session.guard';
import { CsrfGuard } from '../auth/csrf.guard';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { ok, type AuthenticatedRequest } from '../common/http';
import { RuntimeFlagsService } from '../runtime-flags/runtime-flags.service';
import { CharacterArcService, CHARACTER_ARC_DISABLED } from './character-arc.service';

// M3c-6 T16 角色弧光接口层（角色弧光绑定设计 §5.2）：
//   GET    /works/:workId/characters/:characterId/arcs        弧光列表（含阶段）
//   POST   /works/:workId/characters/:characterId/arcs        新建弧光（默认五阶段）
//   GET    /works/:workId/character-arcs/checkup              弧光体检 A-01–A-05
//   GET    /works/:workId/character-arcs/:arcId               弧光详情（阶段与推进事件）
//   PATCH  /works/:workId/character-arcs/:arcId               改名 / 说明 / 归档
//   PUT    /works/:workId/character-arcs/:arcId/stages        替换阶段列表并重排
//   GET    /works/:workId/plot-tree/nodes/:nodeId/character-progress  节点反查（设计 §7.3）
// 路由顺序：checkup 静态段先于 :arcId 注册，请求 /character-arcs/checkup 不会被当作 arcId（A-15）。
// 开关：CHARACTER_ARC 关闭时全部端点 404，旧路径不变。

type CreateArcRequest = z.infer<typeof createCharacterArcRequestSchema>;
type UpdateArcRequest = z.infer<typeof updateCharacterArcRequestSchema>;
type ReplaceStagesRequest = z.infer<typeof replaceCharacterArcStagesRequestSchema>;
type ArcCheckupQuery = z.infer<typeof characterArcCheckupQuerySchema>;

@Controller()
@UseGuards(SessionGuard)
export class CharacterArcController {
  constructor(
    @Inject(CharacterArcService) private readonly arcs: CharacterArcService,
    @Inject(RuntimeFlagsService) private readonly runtimeFlags: RuntimeFlagsService
  ) {}

  private async assertEnabled(request: AuthenticatedRequest, workId: string): Promise<void> {
    const enabled = await this.runtimeFlags.isEnabled('CHARACTER_ARC', {
      authorId: request.author.id,
      workId
    });
    if (!enabled) {
      throw new NotFoundException({ code: CHARACTER_ARC_DISABLED, message: '角色弧光功能未开启' });
    }
  }

  @Get('works/:workId/characters/:characterId/arcs')
  async list(
    @Req() request: AuthenticatedRequest,
    @Param('workId') workId: string,
    @Param('characterId') characterId: string
  ) {
    await this.assertEnabled(request, workId);
    return ok(request, await this.arcs.list(request.author.id, workId, characterId));
  }

  @Post('works/:workId/characters/:characterId/arcs')
  @UseGuards(CsrfGuard)
  async create(
    @Req() request: AuthenticatedRequest,
    @Param('workId') workId: string,
    @Param('characterId') characterId: string,
    @Body(new ZodValidationPipe(createCharacterArcRequestSchema)) input: CreateArcRequest
  ) {
    await this.assertEnabled(request, workId);
    return ok(request, await this.arcs.create(request.author.id, workId, characterId, input));
  }

  // 静态段必须先于 :arcId
  @Get('works/:workId/character-arcs/checkup')
  async checkup(
    @Req() request: AuthenticatedRequest,
    @Param('workId') workId: string,
    @Query(new ZodValidationPipe(characterArcCheckupQuerySchema)) query: ArcCheckupQuery
  ) {
    await this.assertEnabled(request, workId);
    return ok(request, await this.arcs.checkup(request.author.id, workId, query.character_id));
  }

  @Get('works/:workId/character-arcs/:arcId')
  async detail(
    @Req() request: AuthenticatedRequest,
    @Param('workId') workId: string,
    @Param('arcId') arcId: string
  ) {
    await this.assertEnabled(request, workId);
    return ok(request, await this.arcs.detail(request.author.id, workId, arcId));
  }

  @Patch('works/:workId/character-arcs/:arcId')
  @UseGuards(CsrfGuard)
  async update(
    @Req() request: AuthenticatedRequest,
    @Param('workId') workId: string,
    @Param('arcId') arcId: string,
    @Body(new ZodValidationPipe(updateCharacterArcRequestSchema)) input: UpdateArcRequest
  ) {
    await this.assertEnabled(request, workId);
    return ok(request, await this.arcs.update(request.author.id, workId, arcId, input));
  }

  @Put('works/:workId/character-arcs/:arcId/stages')
  @UseGuards(CsrfGuard)
  async replaceStages(
    @Req() request: AuthenticatedRequest,
    @Param('workId') workId: string,
    @Param('arcId') arcId: string,
    @Body(new ZodValidationPipe(replaceCharacterArcStagesRequestSchema)) input: ReplaceStagesRequest
  ) {
    await this.assertEnabled(request, workId);
    return ok(request, await this.arcs.replaceStages(request.author.id, workId, arcId, input));
  }

  @Get('works/:workId/plot-tree/nodes/:nodeId/character-progress')
  async nodeProgress(
    @Req() request: AuthenticatedRequest,
    @Param('workId') workId: string,
    @Param('nodeId') nodeId: string
  ) {
    await this.assertEnabled(request, workId);
    return ok(request, { items: await this.arcs.nodeProgress(request.author.id, workId, nodeId) });
  }
}
