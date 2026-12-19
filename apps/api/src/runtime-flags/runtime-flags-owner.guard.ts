import { CanActivate, ExecutionContext, ForbiddenException, Injectable } from '@nestjs/common';
import { RUNTIME_FLAG_ERROR_CODES } from '@storyforge/contracts';
import { env } from '../config/env';
import type { AuthenticatedRequest } from '../common/http';

// 运行态开关写权限（技术方案 v1.0 §四）：仅 owner 可写。
// 仓库当前没有角色表（authors 只有 id/email/display_name/password_hash），
// 因此 owner 用 env 白名单 RUNTIME_FLAGS_OWNER_IDS 表达：留空 = 无人可写（默认安全）。
// 读端点（effective / ledger / audits）不挂本 Guard，由调用方自行决定是否公开。
@Injectable()
export class RuntimeFlagsOwnerGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest<AuthenticatedRequest>();
    const authorId = request.author?.id;
    if (!authorId || !env.RUNTIME_FLAGS_OWNER_IDS.includes(authorId)) {
      throw new ForbiddenException({
        code: RUNTIME_FLAG_ERROR_CODES.FORBIDDEN,
        message: '仅 owner（RUNTIME_FLAGS_OWNER_IDS）可修改运行态开关'
      });
    }
    return true;
  }
}
