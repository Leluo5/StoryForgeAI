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
import { RuntimeFlagsService } from '../runtime-flags/runtime-flags.service';
import { FeatureSettingsService } from './feature-settings.service';

// W28 T04 功能设置接口（技术方案 v0.2 §五）：
//   GET    /api/v1/feature-settings         注册表分类 + 当前作者生效值 + 覆盖值
//   PUT    /api/v1/feature-settings         提交 basic/advanced 覆盖值（单事务原子失败）
//   DELETE /api/v1/feature-settings/:key    删除单项覆盖回默认（幂等）
// 全部挂 SessionGuard，写操作挂 CsrfGuard；开关 FEATURE_SETTINGS_PANEL 默认关（§八灰度）。
// 批次 3（灰度计划 §三）：面板开关改走运行态开关（作者维度，面板不绑定作品），错误码不变。
export const FEATURE_SETTINGS_DISABLED = 'FEATURE_SETTINGS_PANEL_DISABLED';

@Controller('feature-settings')
@UseGuards(SessionGuard)
export class FeatureSettingsController {
  constructor(
    @Inject(FeatureSettingsService) private readonly settings: FeatureSettingsService,
    @Inject(RuntimeFlagsService) private readonly runtimeFlags: RuntimeFlagsService
  ) {}

  /** 运行态开关判断（RUNTIME_FLAGS_ENABLED=false 时等价 env 直读） */
  private async assertEnabled(request: AuthenticatedRequest): Promise<void> {
    const enabled = await this.runtimeFlags.isEnabled('FEATURE_SETTINGS_PANEL', {
      authorId: request.author.id
    });
    if (!enabled) {
      throw new NotFoundException({
        code: FEATURE_SETTINGS_DISABLED,
        message: '功能设置面板未开启'
      });
    }
  }

  @Get()
  async getSettings(@Req() request: AuthenticatedRequest) {
    await this.assertEnabled(request);
    return ok(request, await this.settings.getSnapshot(request.author.id));
  }

  @Put()
  @UseGuards(CsrfGuard)
  async updateSettings(
    @Req() request: AuthenticatedRequest,
    @Body(new ZodValidationPipe(updateFeatureSettingsRequestSchema)) body: UpdateFeatureSettingsRequest
  ) {
    await this.assertEnabled(request);
    return ok(request, await this.settings.update(request.author.id, body));
  }

  @Delete(':key')
  @HttpCode(HttpStatus.OK)
  @UseGuards(CsrfGuard)
  async removeSetting(@Req() request: AuthenticatedRequest, @Param('key') key: string) {
    await this.assertEnabled(request);
    return ok(request, await this.settings.remove(request.author.id, key));
  }
}
