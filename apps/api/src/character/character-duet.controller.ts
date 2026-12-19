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
import type { CreateDuetTask, DuetMerge } from '@storyforge/contracts';
import { createDuetTaskSchema, duetMergeSchema } from '@storyforge/contracts';
import { CsrfGuard } from '../auth/csrf.guard';
import { SessionGuard } from '../auth/session.guard';
import { ok, type AuthenticatedRequest, type SuccessEnvelope } from '../common/http';
import { RuntimeFlagsService } from '../runtime-flags/runtime-flags.service';
import {
  CharacterDuetService,
  type DuetGroupView,
  type DuetMergeResult
} from './character-duet.service';

// RA-5 T09/T10：同场编排 API（技术方案 §4.4；任务规划 T09/T10，门禁 G5）
// - POST /works/:workId/duet/tasks：创建 2 人对峙任务组（每角色一条 ai_tasks）
// - GET  /works/:workId/duet/groups/:id：任务组状态与两条任务
// - POST /works/:workId/duet/groups/:id/merge：作者确认合并（冲突返回清单，不自动取舍）
// - CHARACTER_DUET 开关关闭 → 三个端点均 404（技术方案 §一「三个端点均 404」）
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

/** 解析合并请求：confirmed 必须为 true（作者确认），否则 400 */
function parseDuetMerge(body: unknown): DuetMerge {
  const parsed = duetMergeSchema.safeParse(body);
  if (!parsed.success) {
    throw new BadRequestException({
      code: 'DUET_MERGE_INVALID',
      message: '合并请求必须由作者确认（confirmed=true）',
      details: { field_errors: parsed.error.flatten().fieldErrors }
    });
  }
  return parsed.data;
}

@Controller()
@UseGuards(SessionGuard)
export class CharacterDuetController {
  constructor(
    @Inject(CharacterDuetService) private readonly duet: CharacterDuetService,
    @Inject(RuntimeFlagsService) private readonly runtimeFlags: RuntimeFlagsService
  ) {}

  private async assertEnabled(request: AuthenticatedRequest, workId: string): Promise<void> {
    const enabled = await this.runtimeFlags.isEnabled('CHARACTER_DUET', {
      authorId: request.author.id,
      workId
    });
    if (!enabled) {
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
    await this.assertEnabled(request, workId);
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
    await this.assertEnabled(request, workId);
    return ok(request, await this.duet.getGroup(request.author.id, workId, id));
  }

  /** 作者确认合并：写回正文走章节行锁 + AI 修订集；冲突返回清单不自动取舍 */
  @Post('works/:workId/duet/groups/:id/merge')
  @HttpCode(HttpStatus.OK)
  @UseGuards(CsrfGuard)
  async mergeGroup(
    @Req() request: AuthenticatedRequest,
    @Param('workId') workId: string,
    @Param('id') id: string,
    @Body() body: unknown
  ): Promise<SuccessEnvelope<DuetMergeResult>> {
    await this.assertEnabled(request, workId);
    const input = parseDuetMerge(body);
    return ok(request, await this.duet.mergeGroup(request.author.id, workId, id, input));
  }
}
