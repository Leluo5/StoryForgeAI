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
        new ArkClawService(env.ARKCLAW_A2A_ENDPOINT, undefined, env.ARKCLAW_A2A_TIMEOUT_MS, audit),
      inject: [AuditService]
    }
  ]
})
export class ArkClawModule {}
