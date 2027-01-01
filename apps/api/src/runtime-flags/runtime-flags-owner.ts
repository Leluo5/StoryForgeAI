import { env } from '../config/env';

// 运行态开关写权限（技术方案 v1.0 §四）：仅 owner 可写。
// 仓库当前没有角色表（authors 只有 id/email/display_name/password_hash），
// 因此 owner 用 env 白名单 RUNTIME_FLAGS_OWNER_IDS 表达：留空 = 无人可写（默认安全）。
// 读端点（effective / ledger / audits）不挂 Guard，由调用方自行决定是否公开。

/** 名单判定：作者是否在 RUNTIME_FLAGS_OWNER_IDS 内（与开关是否启用无关；守卫与审计主体标记共用） */
export function isRuntimeFlagsOwner(authorId: string | undefined): boolean {
  return authorId !== undefined && env.RUNTIME_FLAGS_OWNER_IDS.includes(authorId);
}

/**
 * 会话是否可管理运行态开关：名单成员且 RUNTIME_FLAGS_ENABLED=true。
 * 会话响应的 runtime_flags_owner 取此值——关闭态恒 false，前端据此「非 owner 不渲染、零请求」。
 */
export function canManageRuntimeFlags(authorId: string | undefined): boolean {
  return env.RUNTIME_FLAGS_ENABLED && isRuntimeFlagsOwner(authorId);
}
