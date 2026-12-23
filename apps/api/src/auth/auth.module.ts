import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import type Redis from 'ioredis';
import { env } from '../config/env';
import { AuthorEntity } from '../database/author.entity';
import { NotificationEntity } from '../database/notification.entity';
import { SessionEntity } from '../database/session.entity';
import { AuthController } from './auth.controller';
import {
  AUTH_RATE_LIMIT_CONFIG,
  AUTH_RATE_LIMITER,
  createAuthRateLimitConfig,
  createAuthRateLimiterClient,
  type AuthRateLimitConfig
} from './auth-rate-limit';
import { AuthService } from './auth.service';
import { CsrfGuard } from './csrf.guard';
import { PasswordService } from './password.service';
import { SessionGuard } from './session.guard';

@Module({
  imports: [TypeOrmModule.forFeature([AuthorEntity, SessionEntity, NotificationEntity])],
  controllers: [AuthController],
  providers: [
    AuthService,
    CsrfGuard,
    PasswordService,
    SessionGuard,
    // T1.2：认证面固定窗口限流（Redis；不可达时降级放行）
    {
      provide: AUTH_RATE_LIMITER,
      useFactory: (): Redis => createAuthRateLimiterClient(env.REDIS_URL)
    },
    {
      provide: AUTH_RATE_LIMIT_CONFIG,
      useFactory: (): AuthRateLimitConfig => createAuthRateLimitConfig()
    }
  ],
  // 体验访问码 verify 与 auth 面共用同一限流客户端与配额配置（WritingModule 导入 AuthModule）
  exports: [AuthService, CsrfGuard, PasswordService, SessionGuard, AUTH_RATE_LIMITER, AUTH_RATE_LIMIT_CONFIG]
})
export class AuthModule {}
