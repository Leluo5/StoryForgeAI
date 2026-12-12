import { Module } from '@nestjs/common';
import { AuthModule } from '../../auth/auth.module';
import { RecommendationEventsService } from './recommendation-events.service';
import { OneHopRecallService } from './one-hop-recall.service';
import { ScoringService } from './scoring.service';
import { RecommendationService } from './recommendation.service';
import { RecommendationController } from './recommendation.controller';

// M-Rec-1 推荐模块装配
// T01：行为事件存储；T02：一跳硬召回；T03：打分排序截断缓存；T04：编排层 + API。
// 服务均用 DataSource 注入（与其他 knowledge service 一致），无需 forFeature；
// OneHopRecallService 内部构造 SubgraphSourceLoader（仅依赖 DataSource），不 import CharacterModule，避免模块环。
// ScoringService 为纯计算服务，不依赖 DataSource。
// 控制器用 SessionGuard / CsrfGuard（T04），必须 imports AuthModule，否则 DI 无法解析（全量 e2e 连锁失败）。
@Module({
  imports: [AuthModule],
  controllers: [RecommendationController],
  providers: [RecommendationEventsService, OneHopRecallService, ScoringService, RecommendationService],
  exports: [RecommendationEventsService, OneHopRecallService, ScoringService, RecommendationService]
})
export class RecommendationModule {}
