import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AuthModule } from '../auth/auth.module';
import { RuntimeFlagsModule } from '../runtime-flags/runtime-flags.module';
import { env } from '../config/env';
import { AuditLogEntity } from '../database/audit-log.entity';
import { AuditService } from '../revision/audit.service';
import { ArkClawController } from './arkclaw.controller';
import { ArkClawService } from './arkclaw.service';

// imports 含 RuntimeFlagsModule：ArkClawController 用 ARKCLAW 能力门禁（06 域批次 2）
// AuditService 注入：批次 5（T5.4）ArkClaw 成功/失败审计（只记长度与状态码）
@Module({
  imports: [AuthModule, RuntimeFlagsModule, TypeOrmModule.forFeature([AuditLogEntity])],
  controllers: [ArkClawController],
  providers: [
    AuditService,
    {
      provide: ArkClawService,
      useFactory: (audit: AuditService) =>
        new ArkClawService(
          env.ARKCLAW_A2A_ENDPOINT,
          undefined,
          env.ARKCLAW_A2A_TIMEOUT_MS,
          audit,
          // A2A 对齐项：协议版本 / message.role / 鉴权请求头均走 env，不写死（对端各实现取值有差异）
          { protocolVersion: env.ARKCLAW_A2A_PROTOCOL_VERSION, role: env.ARKCLAW_A2A_ROLE, authHeader: env.ARKCLAW_A2A_AUTH_HEADER }
        ),
      inject: [AuditService]
    }
  ]
})
export class ArkClawModule {}
