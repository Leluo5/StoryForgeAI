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
  Put,
  Req,
  UseGuards
} from '@nestjs/common';
import {
  updateFeatureSettingsRequestSchema,
  type UpdateFeatureSettingsRequest
} from '@storyforge/contracts';
import { CsrfGuard } from '../auth/csrf.guard';
import { SessionGuard } from '../auth/session.guard';
import { ok, type AuthenticatedRequest } from '../common/http';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { env } from '../config/env';
import { FeatureSettingsService } from './feature-settings.service';

// W28 T04 功能设置接口（技术方案 v0.2 §五）：
//   GET    /api/v1/feature-settings         注册表分类 + 当前作者生效值 + 覆盖值
//   PUT    /api/v1/feature-settings         提交 basic/advanced 覆盖值（单事务原子失败）
//   DELETE /api/v1/feature-settings/:key    删除单项覆盖回默认（幂等）
// 全部挂 SessionGuard，写操作挂 CsrfGuard；开关 FEATURE_SETTINGS_PANEL 默认关（§八灰度）。
export const FEATURE_SETTINGS_DISABLED = 'FEATURE_SETTINGS_PANEL_DISABLED';

@Controller('feature-settings')
@UseGuards(SessionGuard)
export class FeatureSettingsController {
  constructor(@Inject(FeatureSettingsService) private readonly settings: FeatureSettingsService) {}

  private assertEnabled(): void {
    if (!env.FEATURE_SETTINGS_PANEL) {
      throw new NotFoundException({
        code: FEATURE_SETTINGS_DISABLED,
        message: '功能设置面板未开启'
      });
    }
  }

  @Get()
  async getSettings(@Req() request: AuthenticatedRequest) {
    this.assertEnabled();
    return ok(request, await this.settings.getSnapshot(request.author.id));
  }

  @Put()
  @UseGuards(CsrfGuard)
  async updateSettings(
    @Req() request: AuthenticatedRequest,
    @Body(new ZodValidationPipe(updateFeatureSettingsRequestSchema)) body: UpdateFeatureSettingsRequest
  ) {
    this.assertEnabled();
    return ok(request, await this.settings.update(request.author.id, body));
  }

  @Delete(':key')
  @HttpCode(HttpStatus.OK)
  @UseGuards(CsrfGuard)
  async removeSetting(@Req() request: AuthenticatedRequest, @Param('key') key: string) {
    this.assertEnabled();
    return ok(request, await this.settings.remove(request.author.id, key));
  }
}
