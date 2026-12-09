import {
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Inject,
  NotFoundException,
  Param,
  Post,
  Query,
  Req,
  ServiceUnavailableException,
  UseGuards
} from '@nestjs/common';
import type {
  CharacterCard,
  CharacterCardQuery,
  CharacterCardPreviewResponse,
  CharacterCardsQuery
} from '@storyforge/contracts';
import { characterCardQuerySchema, characterCardsQuerySchema } from '@storyforge/contracts';
import { CsrfGuard } from '../auth/csrf.guard';
import { SessionGuard } from '../auth/session.guard';
import { ok, type AuthenticatedRequest, type SuccessEnvelope } from '../common/http';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { env } from '../config/env';
import {
  CharacterProfileCardService,
  type ProfileCardRecord
} from './character-profile-card.service';

// RA-1 T04：人设压缩卡 API（技术方案 §4.1/§4.4；任务规划 T04，门禁 G3）
// - 4 端点：单卡 / 批量 / 强制重建 / 预览；批量 ids 上限 50（契约校验）
// - CHARACTER_PROFILE_CARD 开关（技术方案 §5）：关闭 → 503，读路径沿用旧四项字段
// - 跨作品 / 角色不存在 → 404；重建幂等由服务 ON CONFLICT 保证
// - 卡片失败不得阻断任务（服务层兜底 fallback=true）

export const PROFILE_CARD_DISABLED = 'CHARACTER_PROFILE_CARD_DISABLED';

function toCharacterCard(record: ProfileCardRecord): CharacterCard {
  return {
    id: record.id,
    character_id: record.character_id,
    variant: record.variant,
    card_version: record.card_version,
    content: record.content,
    length: record.meta.length,
    // 服务端 meta 为 camelCase 的 templateVersion；契约统一 snake_case（§4.4）
    meta: {
      fields_used: record.meta.fields_used,
      truncated_fields: record.meta.truncated_fields,
      template_version: record.meta.templateVersion,
      relation_ids: record.meta.relation_ids
    },
    profile_source: record.profile_source,
    fallback: record.fallback,
    generated_at: record.generated_at ? record.generated_at.toISOString() : null
  };
}

@Controller()
@UseGuards(SessionGuard)
export class CharacterProfileCardController {
  constructor(@Inject(CharacterProfileCardService) private readonly cards: CharacterProfileCardService) {}

  private assertEnabled(): void {
    if (!env.CHARACTER_PROFILE_CARD) {
      throw new ServiceUnavailableException({
        code: PROFILE_CARD_DISABLED,
        message: '人设压缩卡未启用'
      });
    }
  }

  // 批量取卡（推衍 / 注入 / 预览共用）：GET /works/:workId/character-cards?ids=a,b&variant=focus
  @Get('works/:workId/character-cards')
  @HttpCode(HttpStatus.OK)
  async getCards(
    @Req() request: AuthenticatedRequest,
    @Param('workId') workId: string,
    @Query(new ZodValidationPipe(characterCardsQuerySchema)) query: CharacterCardsQuery
  ): Promise<SuccessEnvelope<{ cards: Record<string, CharacterCard>; missing: string[] }>> {
    this.assertEnabled();
    const map = await this.cards.getCards(request.author.id, workId, query.ids, query.variant);
    const cards: Record<string, CharacterCard> = {};
    for (const [characterId, record] of map) cards[characterId] = toCharacterCard(record);
    const missing = query.ids.filter((id) => !map.has(id));
    return ok(request, { cards, missing });
  }

  // 单卡读取（懒生成）：GET /works/:workId/characters/:characterId/profile-card?variant=normal
  @Get('works/:workId/characters/:characterId/profile-card')
  @HttpCode(HttpStatus.OK)
  async getCard(
    @Req() request: AuthenticatedRequest,
    @Param('workId') workId: string,
    @Param('characterId') characterId: string,
    @Query(new ZodValidationPipe(characterCardQuerySchema)) query: CharacterCardQuery
  ): Promise<SuccessEnvelope<CharacterCard>> {
    this.assertEnabled();
    const record = await this.cards.getCard(request.author.id, workId, characterId, query.variant);
    if (!record) throw new NotFoundException('角色卡片不存在');
    return ok(request, toCharacterCard(record));
  }

  // 预览卡片与字段来源：GET /works/:workId/characters/:characterId/profile-card/preview
  @Get('works/:workId/characters/:characterId/profile-card/preview')
  @HttpCode(HttpStatus.OK)
  async previewCard(
    @Req() request: AuthenticatedRequest,
    @Param('workId') workId: string,
    @Param('characterId') characterId: string,
    @Query(new ZodValidationPipe(characterCardQuerySchema)) query: CharacterCardQuery
  ): Promise<SuccessEnvelope<CharacterCardPreviewResponse>> {
    this.assertEnabled();
    const record = await this.cards.getCard(request.author.id, workId, characterId, query.variant);
    if (!record) throw new NotFoundException('角色卡片不存在');
    return ok(request, { preview: true, card: toCharacterCard(record) });
  }

  // 强制重建（幂等）：POST /works/:workId/characters/:characterId/profile-card/rebuild
  @Post('works/:workId/characters/:characterId/profile-card/rebuild')
  @HttpCode(HttpStatus.OK)
  @UseGuards(CsrfGuard)
  async rebuildCard(
    @Req() request: AuthenticatedRequest,
    @Param('workId') workId: string,
    @Param('characterId') characterId: string,
    @Query(new ZodValidationPipe(characterCardQuerySchema)) query: CharacterCardQuery
  ): Promise<SuccessEnvelope<CharacterCard>> {
    this.assertEnabled();
    const record = await this.cards.rebuildCard(request.author.id, workId, characterId, query.variant);
    if (!record) throw new NotFoundException('角色卡片不存在');
    return ok(request, toCharacterCard(record));
  }
}
