import { Module } from '@nestjs/common';
import { RecommendationEventsService } from './recommendation-events.service';
import { OneHopRecallService } from './one-hop-recall.service';
import { ScoringService } from './scoring.service';

// M-Rec-1 推荐模块装配
// T01：行为事件存储；T02：一跳硬召回（graph 分量）；T03：六项权重打分、多样性、截断、缓存。
// 服务均用 DataSource 注入（与其他 knowledge service 一致），无需 forFeature；
// OneHopRecallService 内部构造 SubgraphSourceLoader（仅依赖 DataSource），不 import CharacterModule，避免模块环。
// ScoringService 为纯计算服务，不依赖 DataSource。
@Module({
  providers: [RecommendationEventsService, OneHopRecallService, ScoringService],
  exports: [RecommendationEventsService, OneHopRecallService, ScoringService]
})
export class RecommendationModule {}
