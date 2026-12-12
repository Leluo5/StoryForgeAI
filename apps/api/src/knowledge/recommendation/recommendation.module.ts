import { Module } from '@nestjs/common';
import { RecommendationEventsService } from './recommendation-events.service';

// M-Rec-1 T01 推荐模块装配
// 当前只有行为事件存储（T01）；召回/打分/API 在 T02–T04 追加进来。
// 事件服务用 DataSource 注入（与其他 knowledge service 一致），无需 forFeature。
@Module({
  providers: [RecommendationEventsService],
  exports: [RecommendationEventsService]
})
export class RecommendationModule {}
