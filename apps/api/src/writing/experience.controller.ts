import {
  Body,
  Controller,
  Get,
  Inject,
  Param,
  Post,
  Req,
  Res
} from '@nestjs/common';
import type { CookieOptions, Response } from 'express';
import type Redis from 'ioredis';
import type {
  ChatExperienceRequest,
  VerifyWorkAccessRequest
} from '@storyforge/contracts';
import {
  chatExperienceRequestSchema,
  verifyWorkAccessRequestSchema
} from '@storyforge/contracts';
import { env } from '../config/env';
import { ok, type RequestWithId } from '../common/http';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import {
  AUTH_RATE_LIMIT_CONFIG,
  AUTH_RATE_LIMITER,
  authRateLimitIp,
  authRateLimitKey,
  enforceAuthRateLimit,
  type AuthRateLimitConfig
} from '../auth/auth-rate-limit';
import {
  EXPERIENCE_TOKEN_COOKIE,
  EXPERIENCE_TOKEN_TTL_MS,
  ExperienceService
} from './experience.service';

/**
 * 体验访问令牌 Cookie 选项（D-3=C）：HttpOnly + SameSite=Lax + Path=/，生产带 Secure。
 * 单站点单 Cookie：令牌与 workId 绑定，访客在同一浏览器先后验证不同作品会覆盖上一个，
 * 回到旧作品时 chat 返回 403「需要验证访问码」，重新输入访问码即可（前端清单见规划 §4.2.1）。
 */
function experienceCookieOptions(): CookieOptions {
  return {
    httpOnly: true,
    sameSite: 'lax',
    secure: env.NODE_ENV === 'production',
    path: '/',
    maxAge: EXPERIENCE_TOKEN_TTL_MS
  };
}

/** F3 在线体验控制器：公开无登录。写作向作品库走 /works（SessionGuard），二者分离。 */
@Controller('experience/works')
export class ExperienceController {
  constructor(
    @Inject(ExperienceService) private readonly service: ExperienceService,
    @Inject(AUTH_RATE_LIMITER) private readonly rateLimiter: Redis | null,
    @Inject(AUTH_RATE_LIMIT_CONFIG) private readonly rateLimit: AuthRateLimitConfig
  ) {}

  /** 公开作品列表 */
  @Get()
  async list(@Req() request: RequestWithId) {
    return ok(request, await this.service.listPublicWorks());
  }

  /** 公开作品详情（含 Coze 绑定元信息，用于渲染体验聊天） */
  @Get(':workId')
  async detail(@Req() request: RequestWithId, @Param('workId') workId: string) {
    return ok(request, await this.service.getPublicWork(workId));
  }

  /**
   * 访问码验证：无码放行（granted + 无 token）；有码校验，通过颁发签名 token。
   * D-3=C：令牌同时写入 HttpOnly Cookie（XSS 无法直读），响应体仍带 token 以兼容
   * 过渡期的 `X-Access-Token` 请求头口径；前端不得再持久化到 localStorage。
   */
  @Post(':workId/verify')
  async verify(
    @Req() request: RequestWithId,
    @Res({ passthrough: true }) response: Response,
    @Param('workId') workId: string,
    @Body(new ZodValidationPipe(verifyWorkAccessRequestSchema)) input: VerifyWorkAccessRequest
  ) {
    // T1.2：访问码按「作品 + 来源 IP」限流，防止在线枚举
    await enforceAuthRateLimit(
      this.rateLimiter,
      response,
      [
        authRateLimitKey('experience-verify', 'work', workId),
        authRateLimitKey('experience-verify', 'ip', authRateLimitIp(request))
      ],
      { max: this.rateLimit.verifyPerMinute, windowSeconds: this.rateLimit.windowSeconds }
    );

    const result = await this.service.verifyAccess(workId, input);
    if (result.token) {
      response.cookie(EXPERIENCE_TOKEN_COOKIE, result.token, experienceCookieOptions());
    }
    return ok(request, result);
  }

  /** SSE 流式聊天：优先读 HttpOnly Cookie（D-3=C），兼容 X-Access-Token 请求头 */
  @Post(':workId/chat')
  async chat(
    @Param('workId') workId: string,
    @Body(new ZodValidationPipe(chatExperienceRequestSchema)) input: ChatExperienceRequest,
    @Req() request: { headers: Record<string, string | undefined>; cookies?: Record<string, string | undefined> },
    @Res() response: Response
  ) {
    const token = request.cookies?.[EXPERIENCE_TOKEN_COOKIE] ?? request.headers['x-access-token'] ?? null;
    await this.service.chatStream({ workId, input, accessToken: token, response });
  }
}
