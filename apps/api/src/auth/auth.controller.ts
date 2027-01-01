import { Body, Controller, Get, HttpCode, HttpStatus, Inject, Post, Req, Res, UnprocessableEntityException, UseGuards } from '@nestjs/common';
import { loginRequestSchema, type Author, type SessionResponse } from '@storyforge/contracts';
import type { CookieOptions, Response } from 'express';
import type Redis from 'ioredis';
import { env } from '../config/env';
import { ok, type AuthenticatedRequest, type RequestWithId, type SuccessEnvelope } from '../common/http';
import { canManageRuntimeFlags } from '../runtime-flags/runtime-flags-owner';
import { CSRF_COOKIE, SESSION_COOKIE } from './auth.constants';
import {
  AUTH_RATE_LIMIT_CONFIG,
  AUTH_RATE_LIMITER,
  authRateLimitAccountKey,
  authRateLimitIp,
  authRateLimitKey,
  enforceAuthRateLimit,
  type AuthRateLimitConfig
} from './auth-rate-limit';
import { AuthService } from './auth.service';
import { CsrfGuard } from './csrf.guard';
import { SessionGuard } from './session.guard';

function cookieOptions(httpOnly: boolean): CookieOptions {
  return {
    httpOnly,
    sameSite: 'lax',
    secure: env.NODE_ENV === 'production',
    path: '/'
  };
}

@Controller('auth')
export class AuthController {
  constructor(
    @Inject(AuthService) private readonly auth: AuthService,
    @Inject(AUTH_RATE_LIMITER) private readonly rateLimiter: Redis | null,
    @Inject(AUTH_RATE_LIMIT_CONFIG) private readonly rateLimit: AuthRateLimitConfig
  ) {}

  @Post('login')
  @HttpCode(HttpStatus.OK)
  async login(
    @Body() body: unknown,
    @Req() request: RequestWithId,
    @Res({ passthrough: true }) response: Response
  ): Promise<SuccessEnvelope<SessionResponse>> {
    const parsed = loginRequestSchema.safeParse(body);
    if (!parsed.success) {
      throw new UnprocessableEntityException({
        message: 'Invalid login input',
        details: { fields: parsed.error.flatten().fieldErrors }
      });
    }

    // T1.2：IP + 账号双键限流，防止无限次试密码（窗口内超限 → 429 + Retry-After）
    await this.limitByIpAndAccount('login', request, response, parsed.data.email);

    const result = await this.auth.login(parsed.data.email, parsed.data.password);
    const maxAge = env.SESSION_TTL_SECONDS * 1000;
    response.cookie(SESSION_COOKIE, result.sessionToken, { ...cookieOptions(true), maxAge });
    response.cookie(CSRF_COOKIE, result.csrfToken, { ...cookieOptions(false), maxAge });
    return ok(request, this.sessionPayload(result.author, result.csrfToken));
  }

  @Post('login-or-register')
  @HttpCode(HttpStatus.OK)
  async loginOrRegister(
    @Body() body: unknown,
    @Req() request: RequestWithId,
    @Res({ passthrough: true }) response: Response
  ): Promise<SuccessEnvelope<SessionResponse & { created: boolean }>> {
    const parsed = loginRequestSchema.safeParse(body);
    if (!parsed.success) {
      throw new UnprocessableEntityException({
        message: 'Invalid login input',
        details: { fields: parsed.error.flatten().fieldErrors }
      });
    }

    // T1.2：登录或注册会创建账号，同样按 IP + 账号限流（防止批量注册 / 爆破）
    await this.limitByIpAndAccount('login-or-register', request, response, parsed.data.email);

    const result = await this.auth.loginOrRegister(parsed.data.email, parsed.data.password);
    const maxAge = env.SESSION_TTL_SECONDS * 1000;
    response.cookie(SESSION_COOKIE, result.sessionToken, { ...cookieOptions(true), maxAge });
    response.cookie(CSRF_COOKIE, result.csrfToken, { ...cookieOptions(false), maxAge });
    return ok(request, { ...this.sessionPayload(result.author, result.csrfToken), created: result.created });
  }

  @Get('session')
  @UseGuards(SessionGuard)
  async session(
    @Req() request: AuthenticatedRequest,
    @Res({ passthrough: true }) response: Response
  ): Promise<SuccessEnvelope<SessionResponse>> {
    // T1.2：会话探测同样计入 IP 配额（本端点已在 SessionGuard 之后，未登录请求不计入）
    await this.limitByIp('session', request, response);

    let csrfToken = request.cookies[CSRF_COOKIE] as string | undefined;
    if (!csrfToken) {
      csrfToken = this.auth.createRawToken();
      response.cookie(CSRF_COOKIE, csrfToken, {
        ...cookieOptions(false),
        maxAge: env.SESSION_TTL_SECONDS * 1000
      });
    }
    return ok(request, this.sessionPayload(request.author, csrfToken));
  }

  @Post('logout')
  @HttpCode(HttpStatus.OK)
  @UseGuards(SessionGuard, CsrfGuard)
  async logout(
    @Req() request: AuthenticatedRequest,
    @Res({ passthrough: true }) response: Response
  ): Promise<SuccessEnvelope<{ logged_out: true }>> {
    // T1.2：注销按 IP 限流（同样在守卫之后，避免影响未登录请求的 401 语义）
    await this.limitByIp('logout', request, response);

    await this.auth.logout(request.cookies[SESSION_COOKIE] as string);
    response.clearCookie(SESSION_COOKIE, cookieOptions(true));
    response.clearCookie(CSRF_COOKIE, cookieOptions(false));
    return ok(request, { logged_out: true });
  }

  /** 会话响应统一出口：runtime_flags_owner 供前端判定是否渲染运行态开关台账（关闭态恒 false，非 owner 零请求） */
  private sessionPayload(author: Author, csrfToken: string): SessionResponse {
    return { author, csrf_token: csrfToken, runtime_flags_owner: canManageRuntimeFlags(author.id) };
  }

  private async limitByIp(
    scope: string,
    request: RequestWithId,
    response: Response
  ): Promise<void> {
    await enforceAuthRateLimit(
      this.rateLimiter,
      response,
      [authRateLimitKey(scope, 'ip', authRateLimitIp(request))],
      { max: this.rateLimit.perMinute, windowSeconds: this.rateLimit.windowSeconds }
    );
  }

  private async limitByIpAndAccount(
    scope: string,
    request: RequestWithId,
    response: Response,
    email: string
  ): Promise<void> {
    await enforceAuthRateLimit(
      this.rateLimiter,
      response,
      [
        authRateLimitKey(scope, 'ip', authRateLimitIp(request)),
        authRateLimitKey(scope, 'account', authRateLimitAccountKey(email))
      ],
      { max: this.rateLimit.perMinute, windowSeconds: this.rateLimit.windowSeconds }
    );
  }
}
