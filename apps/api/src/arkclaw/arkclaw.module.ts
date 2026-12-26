import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { RuntimeFlagsModule } from '../runtime-flags/runtime-flags.module';
import { env } from '../config/env';
import { ArkClawController } from './arkclaw.controller';
import { ArkClawService } from './arkclaw.service';

// imports 含 RuntimeFlagsModule：ArkClawController 用 ARKCLAW 能力门禁（06 域批次 2）
@Module({
  imports: [AuthModule, RuntimeFlagsModule],
  controllers: [ArkClawController],
  providers: [{
    provide: ArkClawService,
    useFactory: () => new ArkClawService(env.ARKCLAW_A2A_ENDPOINT)
  }]
})
export class ArkClawModule {}
