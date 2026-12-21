import { Body, Controller, Get, Inject, Put, Req, UseGuards } from '@nestjs/common';
import {
  updateKnowledgeSettingsRequestSchema,
  type UpdateKnowledgeSettingsRequest
} from '@storyforge/contracts';
import { CsrfGuard } from '../auth/csrf.guard';
import { SessionGuard } from '../auth/session.guard';
import { ok, type AuthenticatedRequest } from '../common/http';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { KnowledgeSettingsService } from './knowledge-settings.service';

// D-6 作者级信任自动标设置接口（接口契约 §5.7.5）：
//   GET /api/v1/knowledge/settings   读取当前作者生效值（默认 off）
//   PUT /api/v1/knowledge/settings   写入（SessionGuard + CsrfGuard）
// 只读写本人：无 author_id 入参，作者身份一律取会话，越权无从表达（他人数据不可见）。
// 与功能设置面板（/feature-settings，运行态灰度）无关，本设置是作者偏好。
@Controller('knowledge')
@UseGuards(SessionGuard)
export class KnowledgeSettingsController {
  constructor(@Inject(KnowledgeSettingsService) private readonly settings: KnowledgeSettingsService) {}

  @Get('settings')
  async getSettings(@Req() request: AuthenticatedRequest) {
    return ok(request, await this.settings.get(request.author.id));
  }

  @Put('settings')
  @UseGuards(CsrfGuard)
  async updateSettings(
    @Req() request: AuthenticatedRequest,
    @Body(new ZodValidationPipe(updateKnowledgeSettingsRequestSchema))
    body: UpdateKnowledgeSettingsRequest
  ) {
    return ok(request, await this.settings.update(request.author.id, body));
  }
}
