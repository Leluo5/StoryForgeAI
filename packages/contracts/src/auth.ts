import { z } from 'zod';

export const loginRequestSchema = z.object({
  email: z.string().trim().email().max(320),
  password: z.string().min(8).max(128)
});
export const authorSchema = z.object({ id: z.string().uuid(), email: z.string().email(), display_name: z.string().min(1).max(80) });
/**
 * runtime_flags_owner：本会话是否可管理运行态开关（RUNTIME_FLAGS_ENABLED=true 且作者在 RUNTIME_FLAGS_OWNER_IDS 名单内）。
 * 关闭态恒为 false；前端据此决定是否渲染台账区块——非 owner 不渲染、零请求（07 协作与治理 T3.1）。
 * 可选字段：旧客户端忽略，旧服务端不下发时前端按 false 处理。
 */
export const sessionResponseSchema = z.object({
  author: authorSchema,
  csrf_token: z.string().min(32),
  runtime_flags_owner: z.boolean().optional()
});
/** 登录或自动注册的响应：created 标记本次是否为自动注册的新账号 */
export const loginOrRegisterResponseSchema = sessionResponseSchema.extend({ created: z.boolean() });
export type LoginRequest = z.infer<typeof loginRequestSchema>;
export type Author = z.infer<typeof authorSchema>;
export type SessionResponse = z.infer<typeof sessionResponseSchema>;
export type LoginOrRegisterResponse = z.infer<typeof loginOrRegisterResponseSchema>;
