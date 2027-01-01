import { CanActivate, ExecutionContext, ForbiddenException, Injectable } from '@nestjs/common';
import { RUNTIME_FLAG_ERROR_CODES } from '@storyforge/contracts';
import type { AuthenticatedRequest } from '../common/http';
import { isRuntimeFlagsOwner } from './runtime-flags-owner';

// 运行态开关写权限：仅 owner（RUNTIME_FLAGS_OWNER_IDS 名单，见 runtime-flags-owner.ts）。
// 非 owner 一律 403（含关闭态：Guard 先于 handler 的 404 判定，记录为现状）。
// 读端点（effective / ledger / audits）不挂本 Guard，由调用方自行决定是否公开。
@Injectable()
export class RuntimeFlagsOwnerGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest<AuthenticatedRequest>();
    if (!isRuntimeFlagsOwner(request.author?.id)) {
      throw new ForbiddenException({
        code: RUNTIME_FLAG_ERROR_CODES.FORBIDDEN,
        message: '仅 owner（RUNTIME_FLAGS_OWNER_IDS）可修改运行态开关'
      });
    }
    return true;
  }
}
