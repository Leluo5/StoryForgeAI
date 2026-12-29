import { Module } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AgentTaskSessionEntity } from '../database/agent-task-session.entity';
import { AgentTaskMessageEntity } from '../database/agent-task-message.entity';
import { AgentTaskCandidateEntity } from '../database/agent-task-candidate.entity';
import { AgentTaskEventEntity } from '../database/agent-task-event.entity';
import { AgentEntity } from '../database/agent.entity';
import { CollabModule } from '../collab/collab.module';
import { ModelModule } from '../model/model.module';
import { AuditService } from '../revision/audit.service';
import { AuthModule } from '../auth/auth.module';
import { RuntimeFlagsModule } from '../runtime-flags/runtime-flags.module';
import { AgentTaskController } from './agent-task.controller';
import { AgentTaskEventsSseService } from './agent-task-events.sse';
import { AgentTaskEventService } from './agent-task-event.service';
import { AgentTaskSessionService } from './agent-task-session.service';
import { AgentChannelRouter } from './agent-channel.router';
import { AgentPlatformChannel } from './agent-platform.channel';
import { AgentModelChannel } from './agent-model.channel';
import { AgentTaskTurnQueue, AGENT_TASK_TURN_QUEUE } from './agent-task-turn.queue';
import { AgentTaskTurnStore, AGENT_TASK_TURN_STORE } from './agent-task-turn.store';
import { AgentTaskTurnProcessor } from './agent-task-turn.processor';
import { AgentTaskCandidateStore } from './agent-task-candidate.store';
import { AGENT_TASK_CANDIDATE_STORE, AGENT_TASK_GENERATION_CARRIER, AGENT_TASK_SPECIALIZED_EXECUTORS } from './agent-task-candidate.types';
import { AgentTaskGenerationAdapters } from './agent-task.generation-adapters';
import { AgentTaskGenerationCarrier } from './agent-task.generation-carrier';
import { AgentTaskSpecializedBridge } from './agent-task.specialized-bridge';
import { createAgentTaskSpecializedExecutors } from './agent-task.specialized.executors';
import { AgentTaskCandidateService } from './agent-task-candidate.service';

/**
 * Agent 任务浮窗模块。
 * P0：会话与事件服务骨架；
 * P1：通道路由、平台多轮适配、模型通道与轮次队列/执行器（Worker 在 main.ts / worker.ts 启动）；
 * P2 起在此注册候选服务与执行器桥接、控制器。
 */
@Module({
  imports: [
    TypeOrmModule.forFeature([
      AgentTaskSessionEntity,
      AgentTaskMessageEntity,
      AgentTaskCandidateEntity,
      AgentTaskEventEntity,
      AgentEntity
    ]),
    // 控制器 SessionGuard / CsrfGuard 的依赖解析（与 model / workflow / collab 模块同一模式）
    AuthModule,
    // 平台通道适配复用 collab/channel 既有 Coze / Flowise 适配器与注册表
    CollabModule,
    // 模型通道调用模型配置中心解析链与 cURL 连接服务
    ModelModule,
    // P4-1：AGENT_TASK_WINDOW 运行态开关门禁
    RuntimeFlagsModule
  ],
  controllers: [AgentTaskController],
  providers: [
    AuditService,
    AgentTaskEventsSseService,
    AgentTaskEventService,
    AgentTaskSessionService,
    AgentChannelRouter,
    AgentPlatformChannel,
    AgentModelChannel,
    AgentTaskTurnStore,
    { provide: AGENT_TASK_TURN_STORE, useExisting: AgentTaskTurnStore },
    { provide: AGENT_TASK_TURN_QUEUE, useClass: AgentTaskTurnQueue },
    AgentTaskTurnProcessor,
    // P2：候选转换、专用任务草案/执行器桥接与生成任务载体
    AgentTaskCandidateStore,
    { provide: AGENT_TASK_CANDIDATE_STORE, useExisting: AgentTaskCandidateStore },
    AgentTaskGenerationAdapters,
    { provide: AGENT_TASK_GENERATION_CARRIER, useClass: AgentTaskGenerationCarrier },
    {
      provide: AGENT_TASK_SPECIALIZED_EXECUTORS,
      useFactory: (moduleRef: ModuleRef) => createAgentTaskSpecializedExecutors(moduleRef),
      inject: [ModuleRef]
    },
    AgentTaskSpecializedBridge,
    AgentTaskCandidateService
  ],
  exports: [
    AgentTaskEventService,
    AgentTaskSessionService,
    AgentChannelRouter,
    AgentPlatformChannel,
    AgentModelChannel,
    AgentTaskTurnProcessor,
    AgentTaskCandidateService,
    AgentTaskGenerationAdapters,
    AgentTaskSpecializedBridge,
    AGENT_TASK_TURN_QUEUE
  ]
})
export class AgentTaskModule {}
