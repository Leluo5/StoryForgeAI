import {
  Body,
  Controller,
  HttpCode,
  HttpStatus,
  Inject,
  NotFoundException,
  Post,
  Req,
  UseGuards
} from '@nestjs/common';
import { arkClawChatRequestSchema, type ArkClawChatRequest, type ArkClawChatResponse } from '@storyforge/contracts';
import { CsrfGuard } from '../auth/csrf.guard';
import { SessionGuard } from '../auth/session.guard';
import { ok, type AuthenticatedRequest, type SuccessEnvelope } from '../common/http';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { ArkClawService } from './arkclaw.service';
import { RuntimeFlagsService } from '../runtime-flags/runtime-flags.service';

@Controller('arkclaw')
@UseGuards(SessionGuard)
export class ArkClawController {
  constructor(
    @Inject(ArkClawService) private readonly arkClaw: ArkClawService,
    @Inject(RuntimeFlagsService) private readonly runtimeFlags: RuntimeFlagsService
  ) {}

  @Post('chat')
  @HttpCode(HttpStatus.OK)
  @UseGuards(CsrfGuard)
  async chat(
    @Req() request: AuthenticatedRequest,
    @Body(new ZodValidationPipe(arkClawChatRequestSchema)) input: ArkClawChatRequest
  ): Promise<SuccessEnvelope<ArkClawChatResponse>> {
    // 能力门禁（06 域批次 2 · D-4=A）：ARKCLAW 关闭时 404，不发起任何外部 A2A 调用
    const enabled = await this.runtimeFlags.isEnabled('ARKCLAW', { authorId: request.author.id });
    if (!enabled) {
      throw new NotFoundException({ code: 'ARKCLAW_DISABLED', message: 'ArkClaw 问答功能未开启' });
    }
    return ok(request, await this.arkClaw.chat(input.message, request.author.id));
  }
}
