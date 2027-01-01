import { Module } from '@nestjs/common';
import { AiTaskModule } from '../ai/ai-task.module';
import { RuntimeFlagsModule } from '../runtime-flags/runtime-flags.module';
import { OpsController } from './ops.controller';
import { OpsService } from './ops.service';

// M6 T05：观测端点独立成模块，只依赖 AiTaskModule 的 SSE 计数与全局 DataSource。
// 07 T5.1：collab 段的 runtime_flag_warnings 需要 RuntimeFlagsService，故引入 RuntimeFlagsModule（其本身只依赖 AuthModule，无环）。
@Module({
  imports: [AiTaskModule, RuntimeFlagsModule],
  controllers: [OpsController],
  providers: [OpsService]
})
export class OpsModule {}
