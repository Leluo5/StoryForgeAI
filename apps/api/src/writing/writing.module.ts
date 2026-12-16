import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { AuthModule } from '../auth/auth.module';
import { RevisionModule } from '../revision/revision.module';
import { WorkEntity } from '../database/work.entity';
import { VolumeEntity } from '../database/volume.entity';
import { ChapterEntity } from '../database/chapter.entity';
import { ChapterChangeEntity } from '../database/chapter-change.entity';
import { WorkController } from './work.controller';
import { WorkService } from './work.service';
import { WorkUploadService } from './work-upload.service';
import { StructureController } from './structure.controller';
import { StructureService } from './structure.service';
import { ChapterSaveController } from './chapter-save.controller';
import { ChapterSaveService } from './chapter-save.service';
import { ChapterBatchController } from './chapter-batch.controller';
import { ChapterBatchService } from './chapter-batch.service';
import { ChapterSearchController } from './chapter-search.controller';
import { ChapterSearchService } from './chapter-search.service';
import { NavigationController } from './navigation.controller';
import { NavigationService } from './navigation.service';
import { ExperienceController } from './experience.controller';
import { ExperienceService } from './experience.service';
import { env } from '../config/env';

@Module({
  imports: [
    TypeOrmModule.forFeature([WorkEntity, VolumeEntity, ChapterEntity, ChapterChangeEntity]),
    AuthModule,
    // 批量操作写审计（01 §五）；RevisionModule 不反向依赖写作模块，无循环
    RevisionModule
  ],
  providers: [
    WorkService,
    StructureService,
    ChapterSaveService,
    ChapterBatchService,
    ChapterSearchService,
    NavigationService,
    ExperienceService,
    {
      provide: WorkUploadService,
      useFactory: (dataSource: DataSource) => new WorkUploadService(dataSource, env.WORK_UPLOADS_DIR),
      inject: [DataSource]
    }
  ],
  // 顺序要求：ChapterBatchController 的静态段 chapters/batch 必须先于
  // StructureController 的 chapters/:chapterId 注册，否则批量请求会被单章路由吃掉
  controllers: [
    WorkController,
    ChapterBatchController,
    ChapterSearchController,
    StructureController,
    ChapterSaveController,
    NavigationController,
    ExperienceController
  ],
  exports: [WorkService, WorkUploadService]
})
export class WritingModule {}
