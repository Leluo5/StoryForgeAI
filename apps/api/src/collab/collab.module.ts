import { Module, forwardRef, type OnModuleInit, Inject, Injectable } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { CollabSettingEntity } from '../database/collab-setting.entity';
import { CharacterEntity } from '../database/character.entity';
import { AgentEntity } from '../database/agent.entity';
import { WorkEntity } from '../database/work.entity';
import { RoleProfileWritebackEntity } from '../database/role-profile-writeback.entity';
import { RoleProfileWritebackFieldEntity } from '../database/role-profile-writeback-field.entity';
import { AgentArchiveOutboxEntity } from '../database/agent-archive-outbox.entity';
import { KnowledgeEntryEntity } from '../database/knowledge-entry.entity';
import { WorkflowEntity } from '../database/workflow.entity';
import { AuthModule } from '../auth/auth.module';
import { AiTaskModule } from '../ai/ai-task.module';
import { SiteConfigModule } from '../site-config/site-config.module';
import { FeatureSettingsModule } from '../feature-settings/feature-settings.module';
import { AgentModule } from '../agent/agent.module';
import { RuntimeFlagsModule } from '../runtime-flags/runtime-flags.module';
import { CollabService } from './collab.service';
import { CollabReadinessService } from './collab-readiness.service';
import { CollabController } from './collab.controller';
import { CollabTaskService } from './collab-task.service';
import { CollabTaskController } from './collab-task.controller';
import { AgentChannelRegistry } from './channel/agent-channel.registry';
import { FlowiseChannel } from './channel/flowise.channel';
import { CozeChannel } from './channel/coze.channel';
import { FastGptClient } from './retrieval/fastgpt.client';
import { CollabTaskHandler } from './collab-task.handler';
import { CollabWritebackService } from './collab-writeback.service';
import { CollabRevertService } from './collab-revert.service';
import { CollabArchiveService } from './collab-archive.service';
import { CollabArchiveQueue } from './collab-archive.queue';
import { CollabArchiveProcessor } from './collab-archive.processor';
import { COLLAB_WRITEBACK_PORT } from './collab-writeback.port';
import { AuditService } from '../revision/audit.service';
import { CozeImportClient } from './coze-import.client';
import { CozeImportService } from './coze-import.service';
import { CozeImportController } from './coze-import.controller';
import { WorkflowRunHandler } from './workflow-run.handler';
import { WorkflowPlatformRegistry } from './workflow-platform.registry';
import { CozeWorkflowAdapter } from './coze-workflow.adapter';
import { FlowiseWorkflowAdapter } from './flowise-workflow.adapter';
import { N8nWorkflowAdapter } from './n8n-workflow.adapter';

/**
 * 通道装配：把 Flowise / Coze 实现注册进 AgentChannelRegistry。
 * 注册表本身不感知具体厂商（端口隔离），装配职责集中在此。
 */
@Injectable()
export class CollabChannelBootstrap implements OnModuleInit {
  constructor(
    @Inject(AgentChannelRegistry) private readonly registry: AgentChannelRegistry,
    @Inject(FlowiseChannel) private readonly flowise: FlowiseChannel,
    @Inject(CozeChannel) private readonly coze: CozeChannel
  ) {}

  onModuleInit(): void {
    if (!this.registry.has('flowise')) this.registry.register(this.flowise);
    if (!this.registry.has('coze')) this.registry.register(this.coze);
  }
}

/**
 * 06 域批次 4（T4.2 / T4.3）· 工作流平台适配层装配。
 * 把 Coze / Flowise / n8n 三家适配器注册进 WorkflowPlatformRegistry（端口隔离），
 * 未知平台一律 400 WORKFLOW_PLATFORM_UNSUPPORTED，不静默回落 Coze（出口判据 3）。
 */
@Injectable()
export class WorkflowPlatformBootstrap implements OnModuleInit {
  constructor(
    @Inject(WorkflowPlatformRegistry) private readonly registry: WorkflowPlatformRegistry,
    @Inject(CozeWorkflowAdapter) private readonly coze: CozeWorkflowAdapter,
    @Inject(FlowiseWorkflowAdapter) private readonly flowise: FlowiseWorkflowAdapter,
    @Inject(N8nWorkflowAdapter) private readonly n8n: N8nWorkflowAdapter
  ) {}

  onModuleInit(): void {
    this.registry.register(this.coze);
    this.registry.register(this.flowise);
    this.registry.register(this.n8n);
  }
}

/**
 * F11 多平台 Agent 协同模块。
 * 组装：CollabService + 通道注册表 + REST 控制器 + 写回服务。
 * 依赖鉴权（SessionGuard → AuthModule）；导出 CollabService 供后续任务编排复用。
 */
@Module({
  imports: [
    TypeOrmModule.forFeature([
      CollabSettingEntity,
      CharacterEntity,
      AgentEntity,
      WorkEntity,
      RoleProfileWritebackEntity,
      RoleProfileWritebackFieldEntity,
      AgentArchiveOutboxEntity,
      KnowledgeEntryEntity,
      WorkflowEntity
    ]),
    AuthModule,
    forwardRef(() => AiTaskModule),
    SiteConfigModule,
    // W28 P1：协同引用上限读任务作者生效值
    FeatureSettingsModule,
    AgentModule,
    // 批次 4：CHARACTER_PROFILE_LINKING 等运行态判定（写回/撤销取合并视图时使用）
    RuntimeFlagsModule
  ],
  providers: [
    CollabService,
    CollabReadinessService,
    CollabTaskService,
    AgentChannelRegistry,
    FlowiseChannel,
    CozeChannel,
    CollabChannelBootstrap,
    FastGptClient,
    CollabTaskHandler,
    CollabRevertService,
    CollabArchiveService,
    CollabArchiveQueue,
    CollabArchiveProcessor,
    AuditService,
    CozeImportClient,
    CozeImportService,
    WorkflowRunHandler,
    // 批次 4（T4.2 / T4.3）：工作流平台适配层（端口隔离 + 三家实现）
    WorkflowPlatformRegistry,
    CozeWorkflowAdapter,
    FlowiseWorkflowAdapter,
    N8nWorkflowAdapter,
    WorkflowPlatformBootstrap,
    { provide: COLLAB_WRITEBACK_PORT, useClass: CollabWritebackService }
  ],
  controllers: [CollabController, CollabTaskController, CozeImportController],
  exports: [CollabService, CollabTaskService, AgentChannelRegistry, FastGptClient, CollabTaskHandler, CollabArchiveService, CollabArchiveQueue, CozeImportClient, WorkflowRunHandler, WorkflowPlatformRegistry]
})
export class CollabModule {}
