import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Inject,
  NotFoundException,
  Param,
  Post,
  Query,
  Req,
  UseGuards
} from '@nestjs/common';
import type { CharacterMemorySummary, CharacterMemoryQuery, MemoryEvent } from '@storyforge/contracts';
import { characterMemoryQuerySchema } from '@storyforge/contracts';
import { CsrfGuard } from '../auth/csrf.guard';
import { SessionGuard } from '../auth/session.guard';
import { ok, type AuthenticatedRequest, type SuccessEnvelope } from '../common/http';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { RuntimeFlagsService } from '../runtime-flags/runtime-flags.service';
import { CharacterMemoryService, type AppendMemoryInput } from './character-memory.service';
import { CharacterMemoryQueryService } from './character-memory-query.service';
import { CharacterMemorySummaryService } from './character-memory-summary.service';

// RA-2 T06：角色记忆 API（技术方案 §六/§七；任务规划 T06，门禁 G3）
// - 4 端点：追加 / 检索 / 软删除 / 重建摘要
// - CHARACTER_MEMORY 开关（技术方案 §七）：写接口（追加/软删除/重建）关闭 → 404；
//   读接口（检索）不受开关影响，保持既有行为
// - 跨作品 / 角色不存在 → 404（服务层校验）；契约校验失败 → 400；同章同角色同摘要 → 409
// - 追加/软删除记 audit_logs 审计（memory_appended / memory_deleted），重建记 memory_summary_rebuilt

export const CHARACTER_MEMORY_DISABLED = 'CHARACTER_MEMORY_DISABLED';

@Controller()
@UseGuards(SessionGuard)
export class CharacterMemoryController {
  constructor(
    @Inject(CharacterMemoryService) private readonly memories: CharacterMemoryService,
    @Inject(CharacterMemoryQueryService) private readonly query: CharacterMemoryQueryService,
    @Inject(CharacterMemorySummaryService) private readonly summary: CharacterMemorySummaryService,
    @Inject(RuntimeFlagsService) private readonly runtimeFlags: RuntimeFlagsService
  ) {}

  /** 写接口开关：关闭 → 404（技术方案 §七「关闭时写接口 404」）；批次 4 改走运行态判定 */
  private async assertWriteEnabled(request: AuthenticatedRequest, workId: string): Promise<void> {
    const enabled = await this.runtimeFlags.isEnabled('CHARACTER_MEMORY', {
      authorId: request.author.id,
      workId
    });
    if (!enabled) {
      throw new NotFoundException({
        code: CHARACTER_MEMORY_DISABLED,
        message: '角色记忆载体未启用'
      });
    }
  }

  // 追加记忆事件：POST /works/:workId/characters/:characterId/memories
  @Post('works/:workId/characters/:characterId/memories')
  @HttpCode(HttpStatus.OK)
  @UseGuards(CsrfGuard)
  async append(
    @Req() request: AuthenticatedRequest,
    @Param('workId') workId: string,
    @Param('characterId') characterId: string,
    @Body() body: AppendMemoryInput
  ): Promise<SuccessEnvelope<MemoryEvent>> {
    await this.assertWriteEnabled(request, workId);
    const event = await this.memories.append(request.author.id, workId, characterId, body);
    return ok(request, event);
  }

  // 检索记忆事件：GET /works/:workId/characters/:characterId/memories
  @Get('works/:workId/characters/:characterId/memories')
  @HttpCode(HttpStatus.OK)
  async search(
    @Req() request: AuthenticatedRequest,
    @Param('workId') workId: string,
    @Param('characterId') characterId: string,
    @Query(new ZodValidationPipe(characterMemoryQuerySchema)) query: CharacterMemoryQuery
  ): Promise<SuccessEnvelope<MemoryEvent[]>> {
    const events = await this.query.search(request.author.id, workId, characterId, query);
    return ok(request, events);
  }

  // 软删除记忆事件：DELETE /works/:workId/characters/:characterId/memories/:eventId
  @Delete('works/:workId/characters/:characterId/memories/:eventId')
  @HttpCode(HttpStatus.OK)
  @UseGuards(CsrfGuard)
  async softDelete(
    @Req() request: AuthenticatedRequest,
    @Param('workId') workId: string,
    @Param('characterId') characterId: string,
    @Param('eventId') eventId: string
  ): Promise<SuccessEnvelope<MemoryEvent>> {
    await this.assertWriteEnabled(request, workId);
    const event = await this.memories.softDelete(request.author.id, workId, characterId, eventId);
    return ok(request, event);
  }

  // 重建阶段摘要：POST /works/:workId/characters/:characterId/memories/summary/rebuild
  @Post('works/:workId/characters/:characterId/memories/summary/rebuild')
  @HttpCode(HttpStatus.OK)
  @UseGuards(CsrfGuard)
  async rebuild(
    @Req() request: AuthenticatedRequest,
    @Param('workId') workId: string,
    @Param('characterId') characterId: string
  ): Promise<SuccessEnvelope<CharacterMemorySummary>> {
    await this.assertWriteEnabled(request, workId);
    const result = await this.summary.rebuild(request.author.id, workId, characterId);
    return ok(request, result);
  }
}
