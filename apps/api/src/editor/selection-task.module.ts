import { Module } from '@nestjs/common';
import type Redis from 'ioredis';
import { AiTaskModule } from '../ai/ai-task.module';
import { AuthModule } from '../auth/auth.module';
import { RevisionModule } from '../revision/revision.module';
import { FeatureSettingsModule } from '../feature-settings/feature-settings.module';
import { env } from '../config/env';
import { SelectionTaskController } from './selection-task.controller';
import { SelectionTaskService, createSelectionRateLimiterClient, SELECTION_RATE_LIMITER } from './selection-task.service';

/**
 * M-Ed-2 选区 AI 模块。
 * - AiTaskModule 提供任务实体操作、SSE 事件总线与 AI_TASK_QUEUE 入队端口（导出复用，不重复建队列）
 * - RevisionModule 提供修订集物化与 resolveOperation 的 ai_set 接受分支（唯一写正文路径）
 * - 限流 Redis 客户端由本模块自建（短超时 + 不重连），不可达时降级放行
 */
@Module({
  imports: [AiTaskModule, RevisionModule, AuthModule, FeatureSettingsModule],
  controllers: [SelectionTaskController],
  providers: [
    SelectionTaskService,
    {
      provide: 'SELECTION_RATE_LIMITER',
      useFactory: (): Redis => createSelectionRateLimiterClient(env.REDIS_URL),
    }
  ]
})
export class SelectionTaskModule {}
