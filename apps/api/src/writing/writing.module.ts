import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { AuthModule } from '../auth/auth.module';
import { WorkEntity } from '../database/work.entity';
import { VolumeEntity } from '../database/volume.entity';
import { ChapterEntity } from '../database/chapter.entity';
import { ChapterChangeEntity } from '../database/chapter-change.entity';
import { WorkController } from './work.controller';
import { WorkService } from './work.service';
import { WorkUploadService } from './work-upload.service';
import { StructureController } from './structure.controller';
import { StructureService } from './structure.service';
import { ChapterNavigationController } from './chapter-navigation.controller';
import { ChapterNavigationService } from './chapter-navigation.service';
import { ChapterStageService } from './chapter-stage.service';
import { WorkImportService } from './work-import.service';
import { WorkbenchController } from './workbench.controller';
import { ChapterSearchService } from './chapter-search.service';
import { ChapterBatchService } from './chapter-batch.service';
import { ChapterContextService } from './chapter-context.service';
import { ChapterSaveController } from './chapter-save.controller';
import { ChapterSaveService } from './chapter-save.service';
import { ExperienceController } from './experience.controller';
import { ExperienceService } from './experience.service';
import { RevisionModule } from '../revision/revision.module';
import { PlotModule } from '../plot/plot.module';
import { env } from '../config/env';

@Module({
  imports: [
    TypeOrmModule.forFeature([WorkEntity, VolumeEntity, ChapterEntity, ChapterChangeEntity]),
    AuthModule,
    // W19 T05：阶段流转审计复用 M2 的 AuditService；W25b：锚点校验调度复用剧情模块
    RevisionModule,
    PlotModule
  ],
  providers: [
    WorkService,
    StructureService,
    ChapterNavigationService,
    ChapterStageService,
    WorkImportService,
    ChapterSearchService,
    ChapterBatchService,
    ChapterContextService,
    ChapterSaveService,
    ExperienceService,
    {
      provide: WorkUploadService,
      useFactory: (dataSource: DataSource) => new WorkUploadService(dataSource, env.WORK_UPLOADS_DIR),
      inject: [DataSource]
    }
  ],
  // 章节导航控制器先于 StructureController 注册：PATCH /chapters/batch 必须先于
  // PATCH /chapters/:chapterId 命中，否则会被当作章节重命名。
  controllers: [WorkController, WorkbenchController, ChapterNavigationController, StructureController, ChapterSaveController, ExperienceController],
  exports: [WorkService, WorkUploadService]
})
export class WritingModule {}
