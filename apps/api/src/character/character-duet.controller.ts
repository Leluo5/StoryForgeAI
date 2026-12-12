import {
  BadRequestException,
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Inject,
  NotFoundException,
  Param,
  Post,
  Req,
  UseGuards
} from '@nestjs/common';
import type { CreateDuetTask } from '@storyforge/contracts';
import { createDuetTaskSchema } from '@storyforge/contracts';
import { CsrfGuard } from '../auth/csrf.guard';
import { SessionGuard } from '../auth/session.guard';
import { ok, type AuthenticatedRequest, type SuccessEnvelope } from '../common/http';
import { env } from '../config/env';
import {
  CharacterDuetService,
  type DuetGroupView
} from './character-duet.service';

// RA-5 T09：同场编排 API（技术方案 §4.4；任务规划 T09，门禁 G5）
// - POST /works/:workId/duet/tasks：创建 2 人对峙任务组（每角色一条 ai_tasks）
// - GET  /works/:workId/duet/groups/:id：任务组状态与两条任务
// - 合并端点属 T10，本卡不提供
// - CHARACTER_DUET 开关关闭 → 两个端点均 404（技术方案 §一「三个端点均 404」）
// - 第三人请求按 B10 返回 400（契约本身拒绝 2 人以外的长度，此处显式转 400，不走默认 422 管道）

export const CHARACTER_DUET_DISABLED = 'CHARACTER_DUET_DISABLED';

/** 解析创建请求：契约失败统一 400，保证「第三人 400」口径（B10） */
function parseCreateDuetTask(body: unknown, workId: string): CreateDuetTask {
  const parsed = createDuetTaskSchema.safeParse(body);
  if (!parsed.success) {
    throw new BadRequestException({
      code: 'DUET_REQUEST_INVALID',
      message: '创建同场任务参数不合法',
      details: { field_errors: parsed.error.flatten().fieldErrors }
    });
  }
  if (parsed.data.work_id !== workId) {
    throw new BadRequestException({
      code: 'DUET_WORK_MISMATCH',
      message: '请求体 work_id 与路径作品不一致'
    });
  }
  return parsed.data;
}

@Controller()
@UseGuards(SessionGuard)
export class CharacterDuetController {
  constructor(@Inject(CharacterDuetService) private readonly duet: CharacterDuetService) {}

  private assertEnabled(): void {
    if (!env.CHARACTER_DUET) {
      throw new NotFoundException({
        code: CHARACTER_DUET_DISABLED,
        message: '同场编排未启用'
      });
    }
  }

  @Post('works/:workId/duet/tasks')
  @HttpCode(HttpStatus.OK)
  @UseGuards(CsrfGuard)
  async createGroup(
    @Req() request: AuthenticatedRequest,
    @Param('workId') workId: string,
    @Body() body: unknown
  ): Promise<SuccessEnvelope<DuetGroupView>> {
    this.assertEnabled();
    const input = parseCreateDuetTask(body, workId);
    return ok(request, await this.duet.createGroup(request.author.id, workId, input));
  }

  @Get('works/:workId/duet/groups/:id')
  @HttpCode(HttpStatus.OK)
  async getGroup(
    @Req() request: AuthenticatedRequest,
    @Param('workId') workId: string,
    @Param('id') id: string
  ): Promise<SuccessEnvelope<DuetGroupView>> {
    this.assertEnabled();
    return ok(request, await this.duet.getGroup(request.author.id, workId, id));
  }
}
