import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { ChapterAnnotationController } from './chapter-annotation.controller';
import { ChapterAnnotationService } from './chapter-annotation.service';
import { CommentAnnotationAdapter } from './comment-annotation.adapter';
import { CharacterAnnotationAdapter } from './character-annotation.adapter';
import { KnowledgeCitationAdapter } from './knowledge-citation.adapter';
import { PlotAnchorAdapter } from './plot-anchor.adapter';

// M-Ed-6 正文批注与知识引用（T03 聚合读取；T04/T05 在此模块追加写路径）
// 无后端开关；灰度靠前端白名单。聚合读取只读、无服务端缓存。
@Module({
  imports: [AuthModule],
  controllers: [ChapterAnnotationController],
  providers: [
    ChapterAnnotationService,
    CommentAnnotationAdapter,
    CharacterAnnotationAdapter,
    KnowledgeCitationAdapter,
    PlotAnchorAdapter
  ],
  exports: [ChapterAnnotationService]
})
export class AnnotationModule {}
