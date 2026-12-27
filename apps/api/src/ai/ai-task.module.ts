import { Module, forwardRef } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AuthModule } from '../auth/auth.module';
import { AiTaskEntity } from '../database/ai-task.entity';
import { AiTaskEventEntity } from '../database/ai-task-event.entity';
import { WorkEntity } from '../database/work.entity';
import { ChapterEntity } from '../database/chapter.entity';
import { RevisionSetEntity } from '../database/revision-set.entity';
import { VersionSnapshotEntity } from '../database/version-snapshot.entity';
import { AuditLogEntity } from '../database/audit-log.entity';
import { AuditService } from '../revision/audit.service';
import { AiTaskService, AI_TASK_QUEUE } from './ai-task.service';
import { AiTaskQueue } from './ai-task.queue';
import { AiTaskProcessor, AI_RESULT_MAPPER } from './ai-task.processor';
import { AiTaskEventBus, AI_TASK_EVENT_BUS, AiTaskSseService, AI_TASK_EVENT_REDIS, createAiTaskRedis } from './ai-task.sse';
import type Redis from 'ioredis';
import { env } from '../config/env';
import { AiResultMapper } from './ai-result.mapper';
import { AI_MODEL_PROVIDER } from './ai-model.provider';
import { buildAiModelProvider, resolveAiModelFromEnv } from './real-ai-model.provider';
import { AiTaskController } from './ai-task.controller';
import { AuthorQuotaGate, AuthorQuotaStatsService } from './ai-quota.gate';
import { AgentModule } from '../agent/agent.module';
import { DerivationSessionEntity } from '../database/derivation-session.entity';
import { DerivationStepEntity } from '../database/derivation-step.entity';
import { PlotNodeEntity } from '../database/plot-node.entity';
import { PlotGenerationDraftEntity } from '../database/plot-generation-draft.entity';
import { PlotTaskHandler } from '../plot/plot-task.handler';
import { PLOT_MODEL_PROVIDER } from '../plot/plot-model.provider';
import { buildPlotModelProvider, resolvePlotModelFromEnv } from '../plot/real-plot-model.provider';
import {
  SELECTION_REWRITE_PROVIDER,
  buildSelectionRewriteProvider,
  resolveSelectionRewriteFromEnv
} from './selection-rewrite.provider';
import { CharacterModule } from '../character/character.module';
import { CollabModule } from '../collab/collab.module';
// P0-3：章节生成路径进程内自调 ContextPort（KnowledgeModule 导出 KnowledgeContextService）
import { KnowledgeModule } from '../knowledge/knowledge.module';
import { FeatureSettingsModule } from '../feature-settings/feature-settings.module';
import { RuntimeFlagsModule } from '../runtime-flags/runtime-flags.module';
import { ModelModule } from '../model/model.module';

/**
 * AI 创作基座模块（M3a）。
 * 组装：任务服务 + BullMQ 队列 + Worker + 事件总线/SSE + AI 模型 Provider + 结果映射。
 * 依赖 M2 修订集（RevisionSetEntity）与审计（AuditService）。
 */
@Module({
  imports: [
    TypeOrmModule.forFeature([
      AiTaskEntity,
      AiTaskEventEntity,
      WorkEntity,
      ChapterEntity,
      RevisionSetEntity,
      VersionSnapshotEntity,
      AuditLogEntity,
      DerivationSessionEntity,
      DerivationStepEntity,
      PlotNodeEntity,
      PlotGenerationDraftEntity
    ]),
    AuthModule,
    AgentModule,
    forwardRef(() => CharacterModule),
    forwardRef(() => CollabModule),
    // P0-3：知识上下文 ContextPort（§5.7.1）；KnowledgeModule 不反向依赖 AiTaskModule，无模块环
    KnowledgeModule,
    // W28 P1 首批：选区提示词预算按作者生效值（功能设置）裁剪
    FeatureSettingsModule,
    // 批次 4：AI_SUBGRAPH_INJECTION 等敏感开关的运行态判定
    RuntimeFlagsModule,
    // 模型配置中心 P3：执行层模型解析适配器（ModelExecutionResolver）；开关关闭时零行为变化
    ModelModule
  ],
  providers: [
    AuditService,
    AiTaskService,
    { provide: AI_TASK_QUEUE, useClass: AiTaskQueue },
    AiTaskProcessor,
    // 06 域批次 6（F-15 / D-8=A）：NODE_ENV=test 不提供 Redis → AiTaskEventBus 纯进程内（测试环境零变化）；
    // 生产提供 Redis 连接 → 事件总线外置到 Redis Pub/Sub，多实例下 SSE 跨实例推送成立。
    {
      provide: AI_TASK_EVENT_REDIS,
      useFactory: () => (process.env.NODE_ENV === 'test' ? undefined : createAiTaskRedis(env.REDIS_URL))
    },
    { provide: AiTaskEventBus, useFactory: (redis?: Redis) => new AiTaskEventBus(redis, true), inject: [AI_TASK_EVENT_REDIS] },
    { provide: AI_TASK_EVENT_BUS, useExisting: AiTaskEventBus },
    AiTaskSseService,
    { provide: AI_RESULT_MAPPER, useClass: AiResultMapper },
    // 06 域批次 5（T5.2）：作者级成本护栏（日用量 / 并发上限）
    AuthorQuotaStatsService,
    AuthorQuotaGate,
    // 章节模型：B1 按 env 装配（凭据存在→OpenAI 兼容真实 Provider，缺失/测试→Mock）。
    // 测试环境 Mock 延迟 400ms，制造「发起→消费完成」的可观测窗口，供状态机/取消用例捕获
    // queued/running；单测直接 new MockAiModelProvider() 不受影响，生产/开发延迟为 0。
    { provide: AI_MODEL_PROVIDER, useFactory: () => buildAiModelProvider(resolveAiModelFromEnv()) },
    // 剧情推衍模型（M3c）：与章节创作模型隔离；测试环境 Mock 延迟 200ms
    PlotTaskHandler,
    { provide: PLOT_MODEL_PROVIDER, useFactory: () => buildPlotModelProvider(resolvePlotModelFromEnv()) },
    // 选区 AI 模型（M-Ed-2 T22）：NODE_ENV=test 或无 Coze/OpenAI 凭据一律 Mock，保证测试不触真实模型
    { provide: SELECTION_REWRITE_PROVIDER, useFactory: () => buildSelectionRewriteProvider(resolveSelectionRewriteFromEnv()) }
  ],
  controllers: [AiTaskController],
  exports: [AiTaskService, AiTaskSseService, AiTaskProcessor, AI_TASK_QUEUE, AI_TASK_EVENT_BUS]
})
export class AiTaskModule {}
