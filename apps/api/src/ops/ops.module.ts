import { Module } from '@nestjs/common';
import { AiTaskModule } from '../ai/ai-task.module';
import { OpsController } from './ops.controller';
import { OpsService } from './ops.service';

// M6 T05：观测端点独立成模块，只依赖 AiTaskModule 的 SSE 计数与全局 DataSource。
@Module({
  imports: [AiTaskModule],
  controllers: [OpsController],
  providers: [OpsService]
})
export class OpsModule {}
