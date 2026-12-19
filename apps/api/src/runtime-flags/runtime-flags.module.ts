import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { RuntimeFlagsOwnerGuard } from './runtime-flags-owner.guard';
import { RuntimeFlagsController } from './runtime-flags.controller';
import { RuntimeFlagsService } from './runtime-flags.service';

// 运行态开关治理模块（技术方案 v1.0 §3.2）：无实体、直接走 DataSource 原生 SQL，
// 因此不需要 TypeOrmModule.forFeature；DataSource 由 TypeOrmModule.forRoot 全局提供。
// 导出 RuntimeFlagsService 供各业务模块把 env.X 换成 isEnabled('X', ctx)。
@Module({
  imports: [AuthModule],
  providers: [RuntimeFlagsService, RuntimeFlagsOwnerGuard],
  controllers: [RuntimeFlagsController],
  exports: [RuntimeFlagsService]
})
export class RuntimeFlagsModule {}
