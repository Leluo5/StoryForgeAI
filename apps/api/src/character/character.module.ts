import { Module, forwardRef } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { CharacterEntity } from '../database/character.entity';
import { CharacterAliasEntity } from '../database/character-alias.entity';
import { CharacterRelationTypeEntity } from '../database/character-relation-type.entity';
import { CharacterRelationEntity } from '../database/character-relation.entity';
import { CharacterViewEntity } from '../database/character-view.entity';
import { CharacterViewNodeEntity } from '../database/character-view-node.entity';
import { CharacterGrowthEventEntity } from '../database/character-growth-event.entity';
import { CharacterArcEntity } from '../database/character-arc.entity';
import { CharacterArcStageEntity } from '../database/character-arc-stage.entity';
import { CharacterAvatarAssetEntity } from '../database/character-avatar-asset.entity';
import { CharacterAiDraftEntity } from '../database/character-ai-draft.entity';
import { CharacterAiCandidateItemEntity } from '../database/character-ai-candidate-item.entity';
import { CharacterPortabilityJobEntity } from '../database/character-portability-job.entity';
import { CharacterTextAnchorEntity } from '../database/character-text-anchor.entity';
import { CharacterArchiveScanEntity } from '../database/character-archive-scan.entity';
import { CharacterMemoryEventEntity } from '../database/character-memory-event.entity';
import { CharacterMemorySummaryEntity } from '../database/character-memory-summary.entity';
import { CharacterDuetGroupEntity } from '../database/character-duet-group.entity';
import { WorkCharacterBindingEntity } from '../database/work-character-binding.entity';
import { ChapterCharacterAppearanceEntity } from '../database/chapter-character-appearance.entity';
import { PlotNodeCharacterOwnerEntity } from '../database/plot-node-character-owner.entity';
import { WorkEntity } from '../database/work.entity';
import { ChapterEntity } from '../database/chapter.entity';
import { PlotNodeEntity } from '../database/plot-node.entity';
import { PlotTreeEntity } from '../database/plot-tree.entity';
import { AiTaskEntity } from '../database/ai-task.entity';
import { AiTaskEventEntity } from '../database/ai-task-event.entity';
import { AuditLogEntity } from '../database/audit-log.entity';
import { AuditService } from '../revision/audit.service';
import { AuthModule } from '../auth/auth.module';
import { SelectionModule } from '../selection/selection.module';
import { FeatureSettingsModule } from '../feature-settings/feature-settings.module';
import { PlotOwnerService } from '../plot/plot-owner.service';
import { RuntimeFlagsModule } from '../runtime-flags/runtime-flags.module';
import { CharacterController } from './character.controller';
import { CharacterRelationController } from './character-relation.controller';
import { CharacterViewController } from './character-view.controller';
import { CharacterGrowthController } from './character-growth.controller';
import { CharacterArcController } from './character-arc.controller';
import { CharacterAvatarController } from './character-avatar.controller';
import { CharacterAiController } from './character-ai.controller';
import { CharacterAnchorController } from './character-anchor.controller';
import { CharacterPortabilityController } from './character-portability.controller';
import { CharacterTaskHandler } from './character-task.handler';
import { CharacterService } from './character.service';
import { CharacterSummaryService } from './character-summary.service';
import { CharacterRelationService, CharacterRelationTypeService } from './character-relation.service';
import { CharacterViewService } from './character-view.service';
import {
  CHARACTER_GRAPH_REDIS,
  CharacterGraphEventBus,
  createCharacterGraphRedis
} from './character-graph.events';
import { CharacterGraphSseService } from './character-graph.sse';
import { env } from '../config/env';
import type Redis from 'ioredis';
import { CharacterGrowthService } from './character-growth.service';
import { CharacterArcService } from './character-arc.service';
import { CharacterAvatarService } from './character-avatar.service';
import { CharacterAiService } from './character-ai.service';
import { CharacterPortabilityService } from './character-portability.service';
import { CharacterArchiveScanService } from './character-scan.service';
import { CharacterAnchorService } from './character-anchor.service';
import { CharacterAvatarModelProvider } from './character-model.provider';
import { CharacterMapTaskHandler } from './character-map.handler';
import { CharacterMapService } from './character-map.service';
import { CharacterMapController } from './character-map.controller';
import { CharacterProfileCardService } from './character-profile-card.service';
import { CharacterProfileCardController } from './character-profile-card.controller';
import { CharacterMemoryService } from './character-memory.service';
import { CharacterMemoryQueryService } from './character-memory-query.service';
import { CharacterMemorySummaryService } from './character-memory-summary.service';
import { CharacterMemoryController } from './character-memory.controller';
import { CharacterProfileBindingService } from './character-profile-binding.service';
import { CharacterProfileBindingController } from './character-profile-binding.controller';
import { CharacterAppearanceService } from './character-appearance.service';
import { CharacterPromotionService } from './character-promotion.service';
import { CharacterAppearanceController } from './character-appearance.controller';
import { CharacterMemoryInjectionService } from './character-memory-injection.service';
import { CharacterDuetService } from './character-duet.service';
import { CharacterDuetController } from './character-duet.controller';
import { SubgraphSourceLoader } from './subgraph/source-loader.service';
import { SubgraphService } from './subgraph/subgraph.service';
import { SubgraphController } from './subgraph/subgraph.controller';
import { CHARACTER_MAP_MODEL_PROVIDER } from './character-map.model';
import {
  buildCharacterMapModelProvider,
  resolveCharacterMapModelFromEnv
} from './character-map.real.provider';
import { AiTaskModule } from '../ai/ai-task.module';
import { ModelModule } from '../model/model.module';

// M3c-2 角色版图模块：角色 / 关系 / 视图 / 成长线 / 归档锚点
@Module({
  imports: [
    TypeOrmModule.forFeature([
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
      CharacterMemoryEventEntity,
      CharacterMemorySummaryEntity,
      CharacterDuetGroupEntity,
      WorkCharacterBindingEntity,
      ChapterCharacterAppearanceEntity,
      PlotNodeCharacterOwnerEntity,
      WorkEntity,
      ChapterEntity,
      PlotNodeEntity,
      PlotTreeEntity,
      AiTaskEntity,
      AiTaskEventEntity,
      AuditLogEntity
    ]),
    AuthModule,
    // W22：characters/index 需要复用选区实体索引服务（与 knowledge/index 同口径）
    SelectionModule,
    // W28 P1：角色列表额度 / 头像上限读作者生效值
    FeatureSettingsModule,
    // 批次 4：CHARACTER_* / AI_SUBGRAPH_INJECTION 敏感开关的运行态判定
    RuntimeFlagsModule,
    forwardRef(() => AiTaskModule),
    // P3b：建图链路 cURL 运行时适配（CharacterMapTaskHandler 注入 ModelConnectionService 解密模板）
    ModelModule
  ],
  providers: [
    CharacterService,
    // 右栏角色就地卡摘要（身份 + 关系一跳 + 最近出场）
    CharacterSummaryService,
    CharacterRelationTypeService,
    CharacterRelationService,
    CharacterViewService,
    // P1-10 角色版图实时更新：GraphChangeEvent 发布端（Redis Stream）+ 图 SSE
    {
      provide: CHARACTER_GRAPH_REDIS,
      useFactory: (): Redis => createCharacterGraphRedis(env.REDIS_URL)
    },
    {
      provide: CharacterGraphEventBus,
      useFactory: (redis: Redis) => new CharacterGraphEventBus(redis, true),
      inject: [CHARACTER_GRAPH_REDIS]
    },
    CharacterGraphSseService,
    CharacterGrowthService,
    CharacterArcService,
    CharacterAvatarService,
    CharacterAiService,
    CharacterPortabilityService,
    CharacterArchiveScanService,
    CharacterAnchorService,
    PlotOwnerService,
    CharacterAvatarModelProvider,
    CharacterTaskHandler,
    CharacterMapTaskHandler,
    CharacterMapService,
    // RA-1 T03：人设压缩卡服务（T04 API / T05 集成共用）
    CharacterProfileCardService,
    // RA-2 T02/T04/T06：角色记忆追加与软删除 / 检索 / 阶段摘要重建
    CharacterMemoryService,
    CharacterMemoryQueryService,
    CharacterMemorySummaryService,
    // RA-3 T02：双层来源合并视图服务（全局档案 + 作品覆盖），T03/T04 复用
    CharacterProfileBindingService,
    // RA-4 T07：章节出场表与 cast 投影（去重 / 软失效 / 稳定排序）
    CharacterAppearanceService,
    // RA-4 T05：流程 B 出场建档（建 characters 行 + 可选出场记录，不写 linked_character_id）
    CharacterPromotionService,
    // RA-5 T09：同场任务组（逐角色注入记忆 / 卡片 / 当前章节关系边）
    CharacterMemoryInjectionService,
    CharacterDuetService,
    // M3c-7 T02：子图数据源只读快照（角色 / 关系 / 节点 / 归属 / 标签，批量查询无 N+1）
    SubgraphSourceLoader,
    // M3c-7 T07：子图预览编排（来源 → 种子 → 扩展 → 标签 → 截断 → 渲染）
    SubgraphService,
    // M4-T8 AI 建图模型 Provider：装配口径同章节 / 剧情（测试环境或开关 mock / 凭据缺失回退 Mock）
    // 运行期「未配置 / 超时 / 限流 / 上游错误」由 FallbackCharacterMapModelProvider 回退 Mock 并记录原因
    { provide: CHARACTER_MAP_MODEL_PROVIDER, useFactory: () => buildCharacterMapModelProvider(resolveCharacterMapModelFromEnv()) },
    AuditService
  ],
  controllers: [
    CharacterController,
    CharacterRelationController,
    CharacterViewController,
    CharacterGrowthController,
    // M3c-6 T16：角色弧光七端点（开关 CHARACTER_ARC 默认关）
    CharacterArcController,
    CharacterAvatarController,
    CharacterAiController,
    CharacterAnchorController,
    CharacterPortabilityController,
    CharacterMapController,
    CharacterProfileCardController,
    // RA-2 T06：角色记忆四端点（追加 / 检索 / 软删除 / 重建摘要）
    CharacterMemoryController,
    // RA-3 T04：角色档案绑定四端点（合并视图 / 差异报告 / 来源切换 / 回滚）
    CharacterProfileBindingController,
    // RA-4 T07：章节 cast 投影端点
    CharacterAppearanceController,
    // RA-5 T09：同场编排端点（创建任务组 / 查询任务组）
    CharacterDuetController,
    // M3c-7 T07：子图预览端点
    SubgraphController
  ],
  exports: [
    CharacterService,
    CharacterRelationService,
    CharacterRelationTypeService,
    CharacterViewService,
    CharacterGrowthService,
    CharacterArcService,
    CharacterArchiveScanService,
    CharacterAnchorService,
    CharacterAiService,
    CharacterAvatarService,
    CharacterTaskHandler,
    CharacterMapTaskHandler,
    CharacterMapService,
    CharacterProfileCardService,
    CharacterMemoryService,
    CharacterMemoryQueryService,
    CharacterMemorySummaryService,
    CharacterProfileBindingService,
    // RA-4 T07：出场服务导出，供 T05 流程 B 建角色行后写入出场记录
    CharacterAppearanceService,
    // M3c-7 T02：子图数据源（T03–T06 与 T07/T08 复用）
    SubgraphSourceLoader,
    // M3c-7 T08：任务接入复用同一编排
    SubgraphService
  ]
})
export class CharacterModule {}
