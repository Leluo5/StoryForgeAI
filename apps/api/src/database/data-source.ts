import 'reflect-metadata';
import { DataSource } from 'typeorm';
import { env } from '../config/env';
import { AuthorEntity } from './author.entity';
import { SessionEntity } from './session.entity';
import { WorkEntity } from './work.entity';
import { VolumeEntity } from './volume.entity';
import { ChapterEntity } from './chapter.entity';
import { ChapterChangeEntity } from './chapter-change.entity';
import { RevisionSetEntity } from './revision-set.entity';
import { VersionSnapshotEntity } from './version-snapshot.entity';
import { CommentThreadEntity } from './comment-thread.entity';
import { TodoEntity } from './todo.entity';
import { NotificationEntity } from './notification.entity';
import { AuditLogEntity } from './audit-log.entity';
import { AiTaskEntity } from './ai-task.entity';
import { AiTaskEventEntity } from './ai-task-event.entity';
import { AgentEntity } from './agent.entity';
import { AiToolEntity } from './ai-tool.entity';
import { PlotTreeEntity } from './plot-tree.entity';
import { PlotGroupEntity } from './plot-group.entity';
import { PlotNodeEntity } from './plot-node.entity';
import { PlotLinkEntity } from './plot-link.entity';
import { PlotBranchEntity } from './plot-branch.entity';
import { PlotVersionEntity } from './plot-version.entity';
import { PlotNodeTextAnchorEntity } from './plot-node-text-anchor.entity';
import { DerivationSessionEntity } from './derivation-session.entity';
import { DerivationStepEntity } from './derivation-step.entity';
import { DerivationCandidateEntity } from './derivation-candidate.entity';
import { PlotDeriveForkEntity } from './plot-derive-fork.entity';
import { PlotGenerationDraftEntity } from './plot-generation-draft.entity';
import { FlowProgressEntity } from './flow-progress.entity';
import { AgentGroupOverrideEntity } from './agent-group-override.entity';
import { RoleAgentBindingEntity } from './role-agent-binding.entity';
import { CharacterEntity } from './character.entity';
import { CharacterAliasEntity } from './character-alias.entity';
import { CharacterRelationTypeEntity } from './character-relation-type.entity';
import { CharacterRelationEntity } from './character-relation.entity';
import { CharacterViewEntity } from './character-view.entity';
import { CharacterViewNodeEntity } from './character-view-node.entity';
import { CharacterGrowthEventEntity } from './character-growth-event.entity';
import { CharacterArcEntity } from './character-arc.entity';
import { CharacterArcStageEntity } from './character-arc-stage.entity';
import { CharacterAvatarAssetEntity } from './character-avatar-asset.entity';
import { CharacterAiDraftEntity } from './character-ai-draft.entity';
import { CharacterAiCandidateItemEntity } from './character-ai-candidate-item.entity';
import { CharacterPortabilityJobEntity } from './character-portability-job.entity';
import { CharacterTextAnchorEntity } from './character-text-anchor.entity';
import { CharacterArchiveScanEntity } from './character-archive-scan.entity';
import { CharacterProfileCardEntity } from './character-profile-card.entity';
import { CharacterMemoryEventEntity } from './character-memory-event.entity';
import { CharacterMemorySummaryEntity } from './character-memory-summary.entity';
import { PlotNodeCharacterOwnerEntity } from './plot-node-character-owner.entity';
import { CollabSettingEntity } from './collab-setting.entity';
import { RoleProfileWritebackEntity } from './role-profile-writeback.entity';
import { RoleProfileWritebackFieldEntity } from './role-profile-writeback-field.entity';
import { AgentTaskCitationEntity } from './agent-task-citation.entity';
import { AgentTaskSessionEntity } from './agent-task-session.entity';
import { AgentTaskMessageEntity } from './agent-task-message.entity';
import { AgentTaskCandidateEntity } from './agent-task-candidate.entity';
import { AgentTaskEventEntity } from './agent-task-event.entity';
import { AgentArchiveOutboxEntity } from './agent-archive-outbox.entity';
import { KnowledgeEntryEntity } from './knowledge-entry.entity';
import { WorkflowEntity } from './workflow.entity';
import { ModelEntity } from './model.entity';
import { ModelBindingEntity } from './model-binding.entity';
import { KnowledgeWorkRefEntity } from './knowledge-work-ref.entity';
import { KnowledgeTagEntity } from './knowledge-tag.entity';
import { KnowledgeTagSuggestionEntity } from './knowledge-tag-suggestion.entity';
import { KnowledgeMergeSuggestionEntity } from './knowledge-merge-suggestion.entity';
import { KnowledgeMergeSnapshotEntity } from './knowledge-merge-snapshot.entity';
import { KnowledgeEntryTagEntity } from './knowledge-entry-tag.entity';
import { KnowledgeEntryLinkEntity } from './knowledge-entry-link.entity';
import { KnowledgeEntryEmbeddingEntity } from './knowledge-entry-embedding.entity';
import { KnowledgeJobEntity } from './knowledge-job.entity';
import { KnowledgeJobEventEntity } from './knowledge-job-event.entity';
import { SiteConfigEntity } from './site-config.entity';
import { ChatRoomEntity } from './chat-room.entity';
import { ChatRoomEventEntity } from './chat-room-event.entity';
import { AgentVersionEntity } from '../agent/agent-version.entity';
import { AuthBase1736899200000 } from './migrations/1736899200000-auth-base';
import { WritingBase1736985600000 } from './migrations/1736985600000-writing-base';
import { RevisionBase1760000000000 } from './migrations/1760000000000-revision-base';
import { AiTaskBase1760100000000 } from './migrations/1760100000000-ai-task-base';
import { AgentConfigBase1760200000000 } from './migrations/1760200000000-agent-config-base';
import { PlotBase1760300000000 } from './migrations/1760300000000-plot-base';
import { AiTaskPlotScope1760300001000 } from './migrations/1760300001000-ai-task-plot-scope';
import { DerivationSessionStartNodeNoFk1760300002000 } from './migrations/1760300002000-derivation-session-start-node-no-fk';
import { AgentProjectLevelUp1760400000000 } from './migrations/1760400000000-agent-project-level-up';
import { CharacterBase1760500000000 } from './migrations/1760500000000-character-base';
import { AiTaskCharacterScope1760500001000 } from './migrations/1760500001000-ai-task-character-scope';
import { CharacterRelationTypeSeed1760500002000 } from './migrations/1760500002000-character-relation-type-seed';
import { CharacterAnchors1760500003000 } from './migrations/1760500003000-character-anchors';
import { PlotNodeCharacterOwners1760500004000 } from './migrations/1760500004000-plot-node-character-owners';
import { CharacterAiTools1760500005000 } from './migrations/1760500005000-character-ai-tools';
import { CollabBase1760700000000 } from './migrations/1760700000000-collab-base';
import { AiTaskRoleProfileScope1760700001000 } from './migrations/1760700001000-ai-task-role-profile-scope';
import { KnowledgeBase1760600000000 } from './migrations/1760600000000-knowledge-base';
import { WorkflowBase1760700002000 } from './migrations/1760700002000-workflow-base';
import { ModelBase1760700003000 } from './migrations/1760700003000-model-base';
import { KnowledgeVector1760600001000 } from './migrations/1760600001000-knowledge-vector';
import { WorkAccessCode1760800000000 } from './migrations/1760800000000-work-access-code';
import { WorkCozeBindings1760900000000 } from './migrations/1760900000000-work-coze-bindings';
import { SiteConfig1761000000000 } from './migrations/1761000000000-site-config';
import { CozeImportOrigin1761100000000 } from './migrations/1761100000000-coze-import-origin';
import { ChatRoom1761200000000 } from './migrations/1761200000000-chat-room';
import { AgentVersionTable1761300000000 } from './migrations/1761300000000-agent-version-table';
import { WorkflowRunScope1761400000000 } from './migrations/1761400000000-workflow-run-scope';
import { CharacterMapScope1761500000000 } from './migrations/1761500000000-character-map-scope';
import { CharacterMapTool1761500001000 } from './migrations/1761500001000-character-map-tool';
import { LegacyIdMapEntity } from './legacy-id-map.entity';
import { LegacyIdMap1761600000000 } from './migrations/1761600000000-legacy-id-map';
import { KnowledgeEntryTypeExpand1761700000000 } from './migrations/1761700000000-knowledge-entry-type-expand';
import { PlotBranchVersion1761800000000 } from './migrations/1761800000000-plot-branch-version';
import { DerivationCharacterRefs1761800001000 } from './migrations/1761800001000-derivation-character-refs';
import { PlotNodeTextAnchors1761800002000 } from './migrations/1761800002000-plot-node-text-anchors';
import { AiTaskEditorScope1761900000000 } from './migrations/1761900000000-ai-task-editor-scope';
import { CharacterProfileCards1762000000000 } from './migrations/1762000000000-character-profile-cards';
import { KnowledgeTagV2Migration1762100000000 } from './migrations/1762100000000-knowledge-tag-v2';
import { KnowledgeTagSuggestionMigration1762100001000 } from './migrations/1762100001000-knowledge-tag-suggestion';
import { Ra0CharacterIdentityMigration1762200000000 } from './migrations/1762200000000-ra0-character-identity';
import { AgentNameUniqueLegacyMigration1762300000000 } from './migrations/1762300000000-agent-name-unique-legacy';
import { CharacterProfileCardArchiveEntity } from './character-profile-card-archive.entity';
import { CharacterProfileCardsArchive1762400000000 } from './migrations/1762400000000-character-profile-cards-archive';
import { CharacterMemory1762500000000 } from './migrations/1762500000000-character-memory';
import { WorkCharacterBindingEntity } from './work-character-binding.entity';
import { ChapterCharacterAppearanceEntity } from './chapter-character-appearance.entity';
import { CharacterDuetGroupEntity } from './character-duet-group.entity';
import { WorkCharacterBinding1762600000000 } from './migrations/1762600000000-work-character-binding';
import { CharacterRelationTemporal1762600000100 } from './migrations/1762600000100-character-relation-temporal';
import { ChapterCharacterAppearance1762600000200 } from './migrations/1762600000200-chapter-character-appearance';
import { CharacterDuetGroup1762600000300 } from './migrations/1762600000300-character-duet-group';
import { WorkCharacterBindingSnapshot1762600000400 } from './migrations/1762600000400-work-character-binding-snapshot';
import { RecommendationEventEntity } from './recommendation-event.entity';
import { RecommendationEvents1762700000000 } from './migrations/1762700000000-recommendation-events';
import { ChapterHookEntity } from './chapter-hook.entity';
import { ChapterHooks1762800000000 } from './migrations/1762800000000-chapter-hooks';
import { PlotFactEntity } from './plot-fact.entity';
import { PlotFactEventEntity } from './plot-fact-event.entity';
import { PlotFacts1762800000100 } from './migrations/1762800000100-plot-facts';
import { PlotLinkCausal1762800000200 } from './migrations/1762800000200-plot-link-causal';
import { CharacterArcs1762800000300 } from './migrations/1762800000300-character-arcs';
import { PlotTemplateApply1762800000400 } from './migrations/1762800000400-plot-template-apply';
import { ReaderFeedbackLinks1762800000500 } from './migrations/1762800000500-reader-feedback-links';
import { PlotDeriveForks1762800000700 } from './migrations/1762800000700-plot-derive-forks';
import { PlotGenerationDiff1762800000800 } from './migrations/1762800000800-plot-generation-diff';
import { PlotNodeStatus1762800000900 } from './migrations/1762800000900-plot-node-status';
import { KnowledgeMergeSuggestions1762800001000 } from './migrations/1762800001000-knowledge-merge-suggestions';
import { KnowledgeMergeJobKind1762800001100 } from './migrations/1762800001100-knowledge-merge-job-kind';
import { KnowledgeMergeSnapshots1762800001200 } from './migrations/1762800001200-knowledge-merge-snapshots';
import { KnowledgeEntryVisibility1762800001300 } from './migrations/1762800001300-knowledge-entry-visibility';
import { PlotNodeTextAnchorSource1762800001400 } from './migrations/1762800001400-plot-node-text-anchor-source';
import { ChapterNavigationMeta1762800001500 } from './migrations/1762800001500-chapter-navigation-meta';
import { ChapterNavigationVolumeTarget1762800001600 } from './migrations/1762800001600-chapter-navigation-volume-target';
import { ChapterStagePipeline1762800001700 } from './migrations/1762800001700-chapter-stage-pipeline';
import { FeatureSettings1762800000600 } from './migrations/1762800000600-feature-settings';
import { ReaderFeedbackLinkEntity } from './reader-feedback-link.entity';
import { PlotAnchorLifecycle1762800001800 } from './migrations/1762800001800-plot-anchor-lifecycle';
import { ChapterDraftOrigins1762800001900 } from './migrations/1762800001900-chapter-draft-origins';
import { WorkBackups1762800002000 } from './migrations/1762800002000-work-backups';
import { PlotAnchorEventEntity } from './plot-anchor-event.entity';
import { ChapterDraftOriginEntity } from './chapter-draft-origin.entity';
import { WorkBackupEntity } from './work-backup.entity';
import { PlotForeshadows1762800002100 } from './migrations/1762800002100-plot-foreshadows';
import { ConsistencyChecks1762800002200 } from './migrations/1762800002200-consistency-checks';
import { PlotForeshadowEntity } from './plot-foreshadow.entity';
import { PlotForeshadowEventEntity } from './plot-foreshadow-event.entity';
import { ConsistencyRunEntity } from './consistency-run.entity';
import { ConsistencyFindingEntity } from './consistency-finding.entity';
import { ConsistencyIgnoreStatEntity } from './consistency-ignore-stat.entity';
import { ConsistencyIgnoreEntity } from './consistency-ignore.entity';
import { ConsistencyCharacterRules1762800002600 } from './migrations/1762800002600-consistency-character-rules';
import { RecommendationFeedbackEntity } from './recommendation-feedback.entity';
import { RecommendationFeedback1762800002300 } from './migrations/1762800002300-recommendation-feedback';
import { KnowledgeTextCitations1762800002400 } from './migrations/1762800002400-knowledge-text-citations';
import { CharacterAvatarBytes1762800002500 } from './migrations/1762800002500-character-avatar-bytes';
import { RuntimeFlags1762800002700 } from './migrations/1762800002700-runtime-flags';
import { KnowledgeAgentJob1762800002800 } from './migrations/1762800002800-knowledge-agent-job';
import { KnowledgeAgentTools1762800002900 } from './migrations/1762800002900-knowledge-agent-tools';
import { KnowledgeToolBindingEntity } from './knowledge-tool-binding.entity';
import { KnowledgeToolBindings1762800003000 } from './migrations/1762800003000-knowledge-tool-bindings';
import { KnowledgeJobConsumption1762800003100 } from './migrations/1762800003100-knowledge-job-consumption';
import { KnowledgeAgentToolsP2_1762800003200 } from './migrations/1762800003200-knowledge-agent-tools-p2';
import { AiTaskConsumption1762800003300 } from './migrations/1762800003300-ai-task-consumption';
import { KnowledgeTrustAutoTag1762800003400 } from './migrations/1762800003400-knowledge-trust-auto-tag';
import { CommentAnchorOrphan1762800003500 } from './migrations/1762800003500-comment-anchor-orphan';
import { CharacterRelationTypeDisable1762800003600 } from './migrations/1762800003600-character-relation-type-disable';
import { NotificationMentionRetire1762800003700 } from './migrations/1762800003700-notification-mention-retire';
import { AuditLogWorkId1762800003800 } from './migrations/1762800003800-audit-log-work-id';
import { AiTaskChannelN8n1762800003900 } from './migrations/1762800003900-ai-task-channel-n8n';
import { AiTaskUsage1762800004000 } from './migrations/1762800004000-ai-task-usage';
import { AiTaskRetentionIndexes1762800004100 } from './migrations/1762800004100-ai-task-retention-indexes';
import { AiModelBindings1762800004200 } from './migrations/1762800004200-ai-model-bindings';
import { ModelConnectionEntity } from './model-connection.entity';
import { AiModelConnections1762800004300 } from './migrations/1762800004300-ai-model-connections';
import { AgentTaskWindow1762800004400 } from './migrations/1762800004400-agent-task-window';
import { CollabRetentionIndexes1762800004500 } from './migrations/1762800004500-collab-retention-indexes';
import { ChapterChangesCreatedIndex1762800004600 } from './migrations/1762800004600-chapter-changes-created-index';

export function createDataSource(
  // 优先读 process.env：env 单例在模块 import 时求值并缓存，测试进程（singleFork）里
  // 若先被某个用例按「无 DATABASE_URL」导入，缓存会把开发默认库带给后续 e2e；
  // 生产环境两者恒等，读取顺序不改变行为。
  databaseUrl: string = process.env.DATABASE_URL ?? env.DATABASE_URL
): DataSource {
  return new DataSource({
    type: 'postgres',
    url: databaseUrl,
    entities: [
      AuthorEntity,
      SessionEntity,
      WorkEntity,
      VolumeEntity,
      ChapterEntity,
      ChapterChangeEntity,
      RevisionSetEntity,
      VersionSnapshotEntity,
      CommentThreadEntity,
      TodoEntity,
      NotificationEntity,
      AuditLogEntity,
      AiTaskEntity,
      AiTaskEventEntity,
      AgentEntity,
      AiToolEntity,
      PlotTreeEntity,
      PlotGroupEntity,
      PlotNodeEntity,
      PlotLinkEntity,
      PlotBranchEntity,
      PlotVersionEntity,
      PlotNodeTextAnchorEntity,
      ReaderFeedbackLinkEntity,
      DerivationSessionEntity,
      DerivationStepEntity,
      DerivationCandidateEntity,
      PlotDeriveForkEntity,
      PlotGenerationDraftEntity,
      FlowProgressEntity,
      AgentGroupOverrideEntity,
      RoleAgentBindingEntity,
      CharacterEntity,
      CharacterAliasEntity,
      CharacterRelationTypeEntity,
      CharacterRelationEntity,
      CharacterViewEntity,
      CharacterViewNodeEntity,
      CharacterGrowthEventEntity,
      CharacterArcEntity,
      CharacterArcStageEntity,
      CharacterAvatarAssetEntity,
      CharacterAiDraftEntity,
      CharacterAiCandidateItemEntity,
      CharacterPortabilityJobEntity,
      CharacterTextAnchorEntity,
      CharacterArchiveScanEntity,
      CharacterProfileCardEntity,
      CharacterProfileCardArchiveEntity,
      CharacterMemoryEventEntity,
      CharacterMemorySummaryEntity,
      WorkCharacterBindingEntity,
      ChapterCharacterAppearanceEntity,
      CharacterDuetGroupEntity,
      RecommendationEventEntity,
      ChapterHookEntity,
      PlotFactEntity,
      PlotFactEventEntity,
      PlotNodeCharacterOwnerEntity,
      CollabSettingEntity,
      RoleProfileWritebackEntity,
      RoleProfileWritebackFieldEntity,
      AgentTaskCitationEntity,
      AgentTaskSessionEntity,
      AgentTaskMessageEntity,
      AgentTaskCandidateEntity,
      AgentTaskEventEntity,
      AgentArchiveOutboxEntity,
      KnowledgeEntryEntity,
      WorkflowEntity,
      ModelEntity,
      ModelBindingEntity,
      ModelConnectionEntity,
      KnowledgeWorkRefEntity,
      KnowledgeTagEntity,
      KnowledgeTagSuggestionEntity,
      KnowledgeMergeSuggestionEntity,
      KnowledgeMergeSnapshotEntity,
      KnowledgeEntryTagEntity,
      KnowledgeEntryLinkEntity,
      KnowledgeEntryEmbeddingEntity,
      KnowledgeJobEntity,
      KnowledgeJobEventEntity,
      KnowledgeToolBindingEntity,
      SiteConfigEntity,
      ChatRoomEntity,
      ChatRoomEventEntity,
      AgentVersionEntity,
      LegacyIdMapEntity,
      PlotAnchorEventEntity,
      ChapterDraftOriginEntity,
      WorkBackupEntity,
      PlotForeshadowEntity,
      PlotForeshadowEventEntity,
      ConsistencyRunEntity,
      ConsistencyFindingEntity,
      ConsistencyIgnoreStatEntity,
      ConsistencyIgnoreEntity,
      RecommendationFeedbackEntity
    ],
    migrations: [
      AuthBase1736899200000,
      WritingBase1736985600000,
      RevisionBase1760000000000,
      AiTaskBase1760100000000,
      AgentConfigBase1760200000000,
      PlotBase1760300000000,
      AiTaskPlotScope1760300001000,
      DerivationSessionStartNodeNoFk1760300002000,
      AgentProjectLevelUp1760400000000,
      CharacterBase1760500000000,
      AiTaskCharacterScope1760500001000,
      CharacterRelationTypeSeed1760500002000,
      CharacterAnchors1760500003000,
      PlotNodeCharacterOwners1760500004000,
      CharacterAiTools1760500005000,
      CollabBase1760700000000,
      AiTaskRoleProfileScope1760700001000,
      KnowledgeBase1760600000000,
      WorkflowBase1760700002000,
      ModelBase1760700003000,
      KnowledgeVector1760600001000,
      WorkAccessCode1760800000000,
      WorkCozeBindings1760900000000,
      SiteConfig1761000000000,
      CozeImportOrigin1761100000000,
      ChatRoom1761200000000,
      AgentVersionTable1761300000000,
      WorkflowRunScope1761400000000,
      CharacterMapScope1761500000000,
      CharacterMapTool1761500001000,
      LegacyIdMap1761600000000,
      KnowledgeEntryTypeExpand1761700000000,
      PlotBranchVersion1761800000000,
      DerivationCharacterRefs1761800001000,
      PlotNodeTextAnchors1761800002000,
      AiTaskEditorScope1761900000000,
      CharacterProfileCards1762000000000,
      KnowledgeTagV2Migration1762100000000,
      KnowledgeTagSuggestionMigration1762100001000,
      Ra0CharacterIdentityMigration1762200000000,
      AgentNameUniqueLegacyMigration1762300000000,
      CharacterProfileCardsArchive1762400000000,
      CharacterMemory1762500000000,
      WorkCharacterBinding1762600000000,
      CharacterRelationTemporal1762600000100,
      ChapterCharacterAppearance1762600000200,
      CharacterDuetGroup1762600000300,
      WorkCharacterBindingSnapshot1762600000400,
      RecommendationEvents1762700000000,
      ChapterHooks1762800000000,
      PlotFacts1762800000100,
      PlotLinkCausal1762800000200,
      CharacterArcs1762800000300,
      PlotTemplateApply1762800000400,
      ReaderFeedbackLinks1762800000500,
      PlotDeriveForks1762800000700,
      PlotGenerationDiff1762800000800,
      PlotNodeStatus1762800000900,
      KnowledgeMergeSuggestions1762800001000,
      KnowledgeMergeJobKind1762800001100,
      KnowledgeMergeSnapshots1762800001200,
      KnowledgeEntryVisibility1762800001300,
      PlotNodeTextAnchorSource1762800001400,
      ChapterNavigationMeta1762800001500,
      ChapterNavigationVolumeTarget1762800001600,
      ChapterStagePipeline1762800001700,
      PlotAnchorLifecycle1762800001800,
      ChapterDraftOrigins1762800001900,
      WorkBackups1762800002000,
      PlotForeshadows1762800002100,
      ConsistencyChecks1762800002200,
      FeatureSettings1762800000600,
      RecommendationFeedback1762800002300,
      KnowledgeTextCitations1762800002400,
      CharacterAvatarBytes1762800002500,
      ConsistencyCharacterRules1762800002600,
      RuntimeFlags1762800002700,
      KnowledgeAgentJob1762800002800,
      KnowledgeAgentTools1762800002900,
      KnowledgeToolBindings1762800003000,
      KnowledgeJobConsumption1762800003100,
      KnowledgeAgentToolsP2_1762800003200,
      AiTaskConsumption1762800003300,
      KnowledgeTrustAutoTag1762800003400,
      CommentAnchorOrphan1762800003500,
      CharacterRelationTypeDisable1762800003600,
      NotificationMentionRetire1762800003700,
      AuditLogWorkId1762800003800,
      AiTaskChannelN8n1762800003900,
      AiTaskUsage1762800004000,
      AiTaskRetentionIndexes1762800004100,
      AiModelBindings1762800004200,
      AiModelConnections1762800004300,
      AgentTaskWindow1762800004400,
      CollabRetentionIndexes1762800004500,
      ChapterChangesCreatedIndex1762800004600
    ],
    migrationsTableName: 'migrations',
    synchronize: false,
    migrationsRun: false,
    logging: false
  });
}

export const AppDataSource = createDataSource();

// M3c-3 知识库 T07：API 启动前检查 vector 扩展存在。
// 缺失时拒绝启动（知识库向量功能无法工作），输出明确错误而非静默降级。
export async function assertKnowledgeVectorExtension(dataSource: DataSource): Promise<void> {
  const row = await dataSource.query<{ exists: boolean }[]>(
    `SELECT EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'vector') AS exists`
  );
  if (!row[0]?.exists) {
    throw new Error(
      'PostgreSQL 缺少 vector 扩展（知识库向量功能依赖）。' +
        '请使用 pgvector/pgvector:pg16 镜像启动数据库，并确认迁移 1760600001000-knowledge-vector 已执行。'
    );
  }
}
