import {
  Body,
  Controller,
  HttpCode,
  Inject,
  NotFoundException,
  Param,
  Patch,
  Post,
  Req,
  UseGuards
} from '@nestjs/common';
import type { z } from 'zod';
import {
  chapterStagePatchRequestSchema,
  workImportRequestSchema
} from '@storyforge/contracts';
import { CsrfGuard } from '../auth/csrf.guard';
import { SessionGuard } from '../auth/session.guard';
import { ok, type AuthenticatedRequest } from '../common/http';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { RuntimeFlagsService } from '../runtime-flags/runtime-flags.service';
import { ChapterStageService } from './chapter-stage.service';
import { WorkImportService } from './work-import.service';

export const CHAPTER_STAGE_PIPELINE_DISABLED = 'CHAPTER_STAGE_PIPELINE_DISABLED';
export const WORKBENCH_IMPORT_DISABLED = 'WORKBENCH_IMPORT_DISABLED';

type ChapterStagePatchRequest = z.infer<typeof chapterStagePatchRequestSchema>;
type WorkImportRequest = z.infer<typeof workImportRequestSchema>;

// W19 工作台六项的后端端点（工作台强化设计 §四 §七）。
// 两个切片各一个开关，默认关；关闭态 404，既有章节与上传端点行为不变。
// 批次 3（灰度计划 §三）：两个写路径开关改走运行态开关，按「作者 + 作品」双约束解析。
@Controller('works/:workId')
@UseGuards(SessionGuard)
export class WorkbenchController {
  constructor(
    @Inject(ChapterStageService) private readonly stage: ChapterStageService,
    @Inject(WorkImportService) private readonly importer: WorkImportService,
    @Inject(RuntimeFlagsService) private readonly runtimeFlags: RuntimeFlagsService
  ) {}

  /** 运行态开关判断（RUNTIME_FLAGS_ENABLED=false 时等价 env 直读） */
  private async assertEnabled(
    flagKey: string,
    code: string,
    message: string,
    request: AuthenticatedRequest,
    workId: string
  ): Promise<void> {
    const enabled = await this.runtimeFlags.isEnabled(flagKey, {
      authorId: request.author.id,
      workId
    });
    if (!enabled) throw new NotFoundException({ code, message });
  }

  @Patch('chapters/:chapterId/stage')
  @UseGuards(CsrfGuard)
  async patchStage(
    @Req() request: AuthenticatedRequest,
    @Param('workId') workId: string,
    @Param('chapterId') chapterId: string,
    @Body(new ZodValidationPipe(chapterStagePatchRequestSchema)) input: ChapterStagePatchRequest
  ) {
    await this.assertEnabled(
      'CHAPTER_STAGE_PIPELINE',
      CHAPTER_STAGE_PIPELINE_DISABLED,
      '章节阶段流水线未开启',
      request,
      workId
    );
    return ok(request, await this.stage.transition(request.author.id, workId, chapterId, input));
  }

  @Post('import/markdown')
  @HttpCode(200)
  @UseGuards(CsrfGuard)
  async importMarkdown(
    @Req() request: AuthenticatedRequest,
    @Param('workId') workId: string,
    @Body(new ZodValidationPipe(workImportRequestSchema)) input: WorkImportRequest
  ) {
    await this.assertEnabled(
      'WORKBENCH_IMPORT',
      WORKBENCH_IMPORT_DISABLED,
      '工作台导入未开启',
      request,
      workId
    );
    return ok(request, await this.importer.import(request.author.id, workId, input));
  }
}
