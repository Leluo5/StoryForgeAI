import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AgentTaskSessionEntity } from '../database/agent-task-session.entity';
import { AgentTaskMessageEntity } from '../database/agent-task-message.entity';
import { AgentTaskCandidateEntity } from '../database/agent-task-candidate.entity';
import { AgentTaskEventEntity } from '../database/agent-task-event.entity';
import { AgentEntity } from '../database/agent.entity';
import { CollabModule } from '../collab/collab.module';
import { ModelModule } from '../model/model.module';
import { AuditService } from '../revision/audit.service';
import { AgentTaskEventService } from './agent-task-event.service';
import { AgentTaskSessionService } from './agent-task-session.service';
import { AgentChannelRouter } from './agent-channel.router';
import { AgentPlatformChannel } from './agent-platform.channel';
import { AgentModelChannel } from './agent-model.channel';
import { AgentTaskTurnQueue, AGENT_TASK_TURN_QUEUE } from './agent-task-turn.queue';
import { AgentTaskTurnStore, AGENT_TASK_TURN_STORE } from './agent-task-turn.store';
import { AgentTaskTurnProcessor } from './agent-task-turn.processor';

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
    // 平台通道适配复用 collab/channel 既有 Coze / Flowise 适配器与注册表
    CollabModule,
    // 模型通道调用模型配置中心解析链与 cURL 连接服务
    ModelModule
  ],
  providers: [
    AuditService,
    AgentTaskEventService,
    AgentTaskSessionService,
    AgentChannelRouter,
    AgentPlatformChannel,
    AgentModelChannel,
    AgentTaskTurnStore,
    { provide: AGENT_TASK_TURN_STORE, useExisting: AgentTaskTurnStore },
    { provide: AGENT_TASK_TURN_QUEUE, useClass: AgentTaskTurnQueue },
    AgentTaskTurnProcessor
  ],
  exports: [
    AgentTaskEventService,
    AgentTaskSessionService,
    AgentChannelRouter,
    AgentPlatformChannel,
    AgentModelChannel,
    AgentTaskTurnProcessor,
    AGENT_TASK_TURN_QUEUE
  ]
})
export class AgentTaskModule {}
