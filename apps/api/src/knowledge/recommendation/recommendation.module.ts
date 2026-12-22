import { Module } from '@nestjs/common';
import { AuthModule } from '../../auth/auth.module';
import { RecommendationEventsService } from './recommendation-events.service';
import { RecommendationFeedbackService } from './recommendation-feedback.service';
import { OneHopRecallService } from './one-hop-recall.service';
import { ScoringService } from './scoring.service';
import { RecommendationService } from './recommendation.service';
import { RecommendationController } from './recommendation.controller';
import { RuntimeFlagsModule } from '../../runtime-flags/runtime-flags.module';
import { KnowledgeRecallService } from '../knowledge-recall.service';

// M-Rec-1 推荐模块装配
// T01：行为事件存储；T02：一跳硬召回；T03：打分排序截断缓存；T04：编排层 + API。
// W20 T03：推荐负反馈（表 + 接口 + 打分降权），由 RecommendationFeedbackService 承载。
// 服务均用 DataSource 注入（与其他 knowledge service 一致），无需 forFeature；
// OneHopRecallService 内部构造 SubgraphSourceLoader（仅依赖 DataSource），不 import CharacterModule，避免模块环。
// ScoringService 为纯计算服务，不依赖 DataSource。
// 控制器用 SessionGuard / CsrfGuard（T04），必须 imports AuthModule，否则 DI 无法解析（全量 e2e 连锁失败）。
// 批次 4：RECOMMENDATION_V1 改走运行态开关，控制器注入 RuntimeFlagsService，故 imports RuntimeFlagsModule。
@Module({
  imports: [AuthModule, RuntimeFlagsModule],
  controllers: [RecommendationController],
  providers: [
    RecommendationEventsService,
    RecommendationFeedbackService,
    OneHopRecallService,
    ScoringService,
    RecommendationService,
    // P1 分层软召回 A–E：KNOWLEDGE_RECALL_LAYERED 开启时替换候选池来源
    KnowledgeRecallService
  ],
  exports: [
    RecommendationEventsService,
    RecommendationFeedbackService,
    OneHopRecallService,
    ScoringService,
    RecommendationService
  ]
})
export class RecommendationModule {}
