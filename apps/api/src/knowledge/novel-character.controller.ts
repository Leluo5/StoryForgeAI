import {
  Body,
  Controller,
  HttpCode,
  HttpStatus,
  Inject,
  Param,
  Post,
  Req,
  UseGuards
} from '@nestjs/common';
import {
  promoteNovelCharacterRequestSchema,
  type PromoteNovelCharacterRequest
} from '@storyforge/contracts';
import { SessionGuard } from '../auth/session.guard';
import { CsrfGuard } from '../auth/csrf.guard';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { ok, type AuthenticatedRequest } from '../common/http';
import { NovelCharacterPromoteService } from './novel-character-promote.service';

/**
 * RA-4 T05 流程 A：小说快照角色提升为知识库档案。
 * POST /knowledge/novels/:novelId/characters/promote
 * - confirm=false（默认）返回将创建的字段清单与重名候选，不落库；
 * - confirm=true 落库并回写 linked_character_id / promoted_at。
 */
@Controller('knowledge')
@UseGuards(SessionGuard)
export class NovelCharacterController {
  constructor(
    @Inject(NovelCharacterPromoteService)
    private readonly promoteService: NovelCharacterPromoteService
  ) {}

  @Post('novels/:novelId/characters/promote')
  @HttpCode(HttpStatus.OK)
  @UseGuards(CsrfGuard)
  async promote(
    @Req() request: AuthenticatedRequest,
    @Param('novelId') novelId: string,
    @Body(new ZodValidationPipe(promoteNovelCharacterRequestSchema))
    input: PromoteNovelCharacterRequest
  ) {
    return ok(request, await this.promoteService.promote(request.author.id, novelId, input));
  }
}
