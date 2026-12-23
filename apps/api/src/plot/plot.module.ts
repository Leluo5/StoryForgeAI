import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { PlotTreeEntity } from '../database/plot-tree.entity';
import { PlotNodeEntity } from '../database/plot-node.entity';
import { PlotBranchEntity } from '../database/plot-branch.entity';
import { PlotVersionEntity } from '../database/plot-version.entity';
import { PlotLinkEntity } from '../database/plot-link.entity';
import { PlotGroupEntity } from '../database/plot-group.entity';
import { PlotNodeTextAnchorEntity } from '../database/plot-node-text-anchor.entity';
import { PlotAnchorEventEntity } from '../database/plot-anchor-event.entity';
import { PlotNodeCharacterOwnerEntity } from '../database/plot-node-character-owner.entity';
import { DerivationSessionEntity } from '../database/derivation-session.entity';
import { DerivationStepEntity } from '../database/derivation-step.entity';
import { DerivationCandidateEntity } from '../database/derivation-candidate.entity';
import { PlotDeriveForkEntity } from '../database/plot-derive-fork.entity';
import { AiTaskEntity } from '../database/ai-task.entity';
import { AiTaskEventEntity } from '../database/ai-task-event.entity';
import { AuditLogEntity } from '../database/audit-log.entity';
import { WorkEntity } from '../database/work.entity';
import { CharacterEntity } from '../database/character.entity';
import { ChapterEntity } from '../database/chapter.entity';
import { PlotGenerationDraftEntity } from '../database/plot-generation-draft.entity';
import { ChapterHookEntity } from '../database/chapter-hook.entity';
import { PlotFactEntity } from '../database/plot-fact.entity';
import { PlotFactEventEntity } from '../database/plot-fact-event.entity';
// W25a 剧情 §2.8–§2.10
import { PlotForeshadowEntity } from '../database/plot-foreshadow.entity';
import { PlotForeshadowEventEntity } from '../database/plot-foreshadow-event.entity';
import { ConsistencyRunEntity } from '../database/consistency-run.entity';
import { ConsistencyFindingEntity } from '../database/consistency-finding.entity';
import { ConsistencyIgnoreStatEntity } from '../database/consistency-ignore-stat.entity';
import { ConsistencyIgnoreEntity } from '../database/consistency-ignore.entity';
import { ForeshadowController } from './foreshadow.controller';
import { ForeshadowService } from './foreshadow.service';
import { TimelineController } from './timeline.controller';
import { TimelineService } from './timeline.service';
import { ConsistencyController } from './consistency.controller';
import { ConsistencyService } from './consistency.service';
import { AuditService } from '../revision/audit.service';
import { AuthModule } from '../auth/auth.module';
import { AgentModule } from '../agent/agent.module';
import { AiTaskModule } from '../ai/ai-task.module';
import { ChatRoomModule } from '../chat-room/chat-room.module';
import { PlotController } from './plot.controller';
import { PlotTreeService } from './plot-tree.service';
import { PlotBranchService } from './plot-branch.service';
import { PlotVersionService } from './plot-version.service';
import { PlotAnchorService } from './plot-anchor.service';
import { PlotDerivationService } from './plot-derivation.service';
import { PlotRoomSyncService } from './plot-room-sync.service';
import { PlotOwnerService } from './plot-owner.service';
import { PlotGenerationController } from './plot-generation.controller';
import { PlotGenerationService } from './plot-generation.service';
import { PlotOwnerController } from './plot-owner.controller';
import { PlotBranchController } from './plot-branch.controller';
import { PlotVersionController } from './plot-version.controller';
import { PlotAnchorController } from './plot-anchor.controller';
import { PlotAnchorLifecycleController } from './plot-anchor-lifecycle.controller';
import { PlotAnchorLifecycleService } from './plot-anchor-lifecycle.service';
import { PlotHooksController } from './plot-hooks.controller';
import { PlotHooksService } from './plot-hooks.service';
import { PlotFactsController } from './plot-facts.controller';
import { PlotFactsService } from './plot-facts.service';
import { PlotCausalController } from './plot-causal.controller';
import { PlotTemplateController } from './plot-template.controller';
import { PlotTemplateService } from './plot-template.service';
import { ReaderFeedbackController } from './reader-feedback.controller';
import { ReaderFeedbackService } from './reader-feedback.service';
import { ReaderFeedbackLinkEntity } from '../database/reader-feedback-link.entity';
import { PlotForkController } from './plot-fork.controller';
import { PlotForkService } from './plot-fork.service';
import { PlotDiffController } from './plot-diff.controller';
import { PlotDiffService } from './plot-diff.service';
import { PlotHealthController } from './plot-health.controller';
import { PlotHealthService } from './plot-health.service';
import { PlotNodeDraftController } from './plot-node-draft.controller';
import { PlotNodeDraftService } from './plot-node-draft.service';
import { PLOT_NODE_DRAFT_WRITER } from './plot-node-draft.writer';
import { RevisionModule } from '../revision/revision.module';
import { RuntimeFlagsModule } from '../runtime-flags/runtime-flags.module';

// M3c-1/M3c-2 剧情模块：剧情树 + 归属 + 推衍 + 自动建树草稿
@Module({
  imports: [
    TypeOrmModule.forFeature([
      PlotTreeEntity,
      PlotNodeEntity,
      PlotBranchEntity,
      PlotVersionEntity,
      PlotLinkEntity,
      PlotGroupEntity,
      PlotNodeTextAnchorEntity,
      PlotAnchorEventEntity,
      PlotNodeCharacterOwnerEntity,
      DerivationSessionEntity,
      DerivationStepEntity,
      DerivationCandidateEntity,
      AiTaskEntity,
      AiTaskEventEntity,
      WorkEntity,
      CharacterEntity,
      ChapterEntity,
      PlotGenerationDraftEntity,
      AuditLogEntity,
      ChapterHookEntity,
      PlotFactEntity,
      PlotFactEventEntity,
      ReaderFeedbackLinkEntity,
      PlotDeriveForkEntity,
      PlotForeshadowEntity,
      PlotForeshadowEventEntity,
      ConsistencyRunEntity,
      ConsistencyFindingEntity,
      ConsistencyIgnoreStatEntity,
      ConsistencyIgnoreEntity
    ]),
    AuthModule,
    AgentModule,
    AiTaskModule,
    ChatRoomModule,
    RevisionModule,
    // 运行态开关：伏笔台账（PLOT_FORESHADOW）试点接线，其余调用点本阶段保持 env 直读
    RuntimeFlagsModule
  ],
  providers: [
    PlotTreeService,
    PlotBranchService,
    PlotVersionService,
    PlotAnchorService,
    PlotDerivationService,
    PlotRoomSyncService,
    PlotOwnerService,
    PlotGenerationService,
    PlotHooksService,
    PlotFactsService,
    PlotTemplateService,
    ReaderFeedbackService,
    PlotForkService,
    PlotDiffService,
    PlotHealthService,
    PlotNodeDraftService,
    // W17 T08：通用修订接受路径按令牌回写锚点（RevisionService 用 ModuleRef 惰性获取）
    { provide: PLOT_NODE_DRAFT_WRITER, useExisting: PlotNodeDraftService },
    PlotAnchorLifecycleService,
    ForeshadowService,
    TimelineService,
    ConsistencyService,
    AuditService
  ],
  controllers: [
    PlotController,
    PlotGenerationController,
    PlotOwnerController,
    PlotBranchController,
    PlotVersionController,
    PlotAnchorController,
    PlotAnchorLifecycleController,
    PlotHooksController,
    PlotFactsController,
    PlotCausalController,
    PlotTemplateController,
    ReaderFeedbackController,
    PlotForkController,
    PlotDiffController,
    PlotHealthController,
    PlotNodeDraftController,
    ForeshadowController,
    TimelineController,
    ConsistencyController
  ],
  exports: [PlotTreeService, PlotBranchService, PlotVersionService, PlotAnchorService, PlotAnchorLifecycleService, PlotDerivationService, PlotOwnerService, PlotGenerationService, PlotHooksService, PlotFactsService, PlotTemplateService, ReaderFeedbackService, PlotForkService, PlotDiffService, PlotHealthService, PlotNodeDraftService, PLOT_NODE_DRAFT_WRITER]
})
export class PlotModule {}
