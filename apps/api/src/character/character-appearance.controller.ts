import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Inject,
  Param,
  Post,
  Req,
  UseGuards
} from '@nestjs/common';
import {
  createCharacterAppearanceRequestSchema,
  type CreateCharacterAppearanceRequest
} from '@storyforge/contracts';
import { SessionGuard } from '../auth/session.guard';
import { CsrfGuard } from '../auth/csrf.guard';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { ok, type AuthenticatedRequest } from '../common/http';
import { CharacterAppearanceService } from './character-appearance.service';
import { CharacterPromotionService } from './character-promotion.service';

// RA-4 T07 章节 cast 投影 + T05 流程 B 出场建档。
// cast 只提供读取；出场写入复用 roleMarks / 锚点流程与流程 B，
// 不新增第三个手工入口（source=manual 走既有 roleMarks）。
@Controller()
@UseGuards(SessionGuard)
export class CharacterAppearanceController {
  constructor(
    @Inject(CharacterAppearanceService) private readonly appearances: CharacterAppearanceService,
    @Inject(CharacterPromotionService) private readonly promotion: CharacterPromotionService
  ) {}

  @Get('works/:workId/chapters/:chapterId/cast')
  async cast(
    @Req() request: AuthenticatedRequest,
    @Param('workId') workId: string,
    @Param('chapterId') chapterId: string
  ) {
    return ok(request, await this.appearances.listCast(request.author.id, workId, chapterId));
  }

  /**
   * W20 T04：角色卡「最近出场」——以出场表为权威，按章序倒序取最近 5 章。
   * 只读；跨作品/不存在角色 404。
   */
  @Get('works/:workId/characters/:characterId/appearances')
  async recentAppearances(
    @Req() request: AuthenticatedRequest,
    @Param('workId') workId: string,
    @Param('characterId') characterId: string
  ) {
    return ok(request, await this.appearances.listRecentAppearances(request.author.id, workId, characterId));
  }

  /**
   * 流程 B：出场建档。建作品 characters 行（不写 linked_character_id），
   * 可选同批写入章节出场记录；重名命中返回候选（allow_duplicate=true 时才继续建档）。
   */
  @Post('works/:workId/characters/appearances')
  @HttpCode(HttpStatus.OK)
  @UseGuards(CsrfGuard)
  async createFromAppearance(
    @Req() request: AuthenticatedRequest,
    @Param('workId') workId: string,
    @Body(new ZodValidationPipe(createCharacterAppearanceRequestSchema))
    input: CreateCharacterAppearanceRequest
  ) {
    return ok(request, await this.promotion.createFromAppearance(request.author.id, workId, input));
  }
}
