import { Module } from '@nestjs/common';
import { RecommendationEventsService } from './recommendation-events.service';
import { OneHopRecallService } from './one-hop-recall.service';

// M-Rec-1 推荐模块装配
// T01：行为事件存储；T02：一跳硬召回（graph 分量）。召回/打分/API 在 T03–T04 追加。
// 服务均用 DataSource 注入（与其他 knowledge service 一致），无需 forFeature；
// OneHopRecallService 内部构造 SubgraphSourceLoader（仅依赖 DataSource），不 import CharacterModule，避免模块环。
@Module({
  providers: [RecommendationEventsService, OneHopRecallService],
  exports: [RecommendationEventsService, OneHopRecallService]
})
export class RecommendationModule {}
