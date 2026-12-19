import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Inject,
  NotFoundException,
  Param,
  Post,
  Put,
  Req,
  UseGuards
} from '@nestjs/common';
import type { ProfileDiffEntry, SetProfileBinding } from '@storyforge/contracts';
import { setProfileBindingSchema } from '@storyforge/contracts';
import type { WorkCharacterBindingEntity } from '../database/work-character-binding.entity';
import { CsrfGuard } from '../auth/csrf.guard';
import { SessionGuard } from '../auth/session.guard';
import { ok, type AuthenticatedRequest, type SuccessEnvelope } from '../common/http';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { RuntimeFlagsService } from '../runtime-flags/runtime-flags.service';
import {
  CharacterProfileBindingService,
  type MergedProfileResult
} from './character-profile-binding.service';

// RA-3 T04：角色档案绑定 API（技术方案 §六/§七；任务规划 T04，门禁 G2）
// - 4 端点：GET profile（合并视图）/ GET profile-diff（差异报告）/
//   PUT profile-binding（来源切换与覆盖设置）/ POST profile-binding/rollback（回滚）
// - 全部 @UseGuards(SessionGuard)；写端点（PUT/POST）加 @UseGuards(CsrfGuard)
// - CHARACTER_BINDING_V2 开关（技术方案 §七）：写端点关闭 → 404；读端点不受开关影响
// - 批次 4（灰度计划 §三）改走运行态判定：关闭态仍 404 + 既有错误码
// - 跨作品 / 角色不存在 → 404（服务层校验）；契约校验失败 → 400；未登录 → 401
// - F11 写回保持既有行为（PATCH characters 写 profile_overrides），本控制器只读/绑定管理，不重复写全局

export const CHARACTER_BINDING_DISABLED = 'CHARACTER_BINDING_DISABLED';

@Controller()
@UseGuards(SessionGuard)
export class CharacterProfileBindingController {
  constructor(
    @Inject(CharacterProfileBindingService) private readonly binding: CharacterProfileBindingService,
    @Inject(RuntimeFlagsService) private readonly runtimeFlags: RuntimeFlagsService
  ) {}

  /** 写接口开关：关闭 → 404（技术方案 §七「关闭时写接口 404」） */
  private async assertWriteEnabled(request: AuthenticatedRequest, workId: string): Promise<void> {
    const enabled = await this.runtimeFlags.isEnabled('CHARACTER_BINDING_V2', {
      authorId: request.author.id,
      workId
    });
    if (!enabled) {
      throw new NotFoundException({
        code: CHARACTER_BINDING_DISABLED,
        message: '角色档案绑定未启用'
      });
    }
  }

  // 合并视图：GET /works/:workId/characters/:characterId/profile
  @Get('works/:workId/characters/:characterId/profile')
  @HttpCode(HttpStatus.OK)
  async getProfile(
    @Req() request: AuthenticatedRequest,
    @Param('workId') workId: string,
    @Param('characterId') characterId: string
  ): Promise<SuccessEnvelope<MergedProfileResult>> {
    const result = await this.binding.getMergedProfile(
      request.author.id,
      workId,
      characterId
    );
    return ok(request, result);
  }

  // 差异报告：GET /works/:workId/characters/:characterId/profile-diff
  @Get('works/:workId/characters/:characterId/profile-diff')
  @HttpCode(HttpStatus.OK)
  async getProfileDiff(
    @Req() request: AuthenticatedRequest,
    @Param('workId') workId: string,
    @Param('characterId') characterId: string
  ): Promise<SuccessEnvelope<ProfileDiffEntry[]>> {
    const diff = await this.binding.getProfileDiff(request.author.id, workId, characterId);
    return ok(request, diff);
  }

  // 来源切换与覆盖设置：PUT /works/:workId/characters/:characterId/profile-binding
  @Put('works/:workId/characters/:characterId/profile-binding')
  @HttpCode(HttpStatus.OK)
  @UseGuards(CsrfGuard)
  async setBinding(
    @Req() request: AuthenticatedRequest,
    @Param('workId') workId: string,
    @Param('characterId') characterId: string,
    @Body(new ZodValidationPipe(setProfileBindingSchema)) body: SetProfileBinding
  ): Promise<SuccessEnvelope<WorkCharacterBindingEntity>> {
    await this.assertWriteEnabled(request, workId);
    const saved = await this.binding.setBinding(
      request.author.id,
      workId,
      characterId,
      body
    );
    return ok(request, saved);
  }

  // 回滚：POST /works/:workId/characters/:characterId/profile-binding/rollback
  @Post('works/:workId/characters/:characterId/profile-binding/rollback')
  @HttpCode(HttpStatus.OK)
  @UseGuards(CsrfGuard)
  async rollbackBinding(
    @Req() request: AuthenticatedRequest,
    @Param('workId') workId: string,
    @Param('characterId') characterId: string
  ): Promise<SuccessEnvelope<WorkCharacterBindingEntity>> {
    await this.assertWriteEnabled(request, workId);
    const saved = await this.binding.rollbackBinding(
      request.author.id,
      workId,
      characterId
    );
    return ok(request, saved);
  }
}
