import type { ChapterInput, VolumeInput } from './structure-input.types';
import type { ChapterNavStageRequest, ChapterNavWordTargetRequest } from '@storyforge/contracts';
import {
  chapterInputSchema,
  chapterNavStageRequestSchema,
  chapterNavWordTargetRequestSchema,
  reorderRequestSchema,
  volumeInputSchema
} from '@storyforge/contracts';
import { Body, Controller, Get, Inject, NotFoundException, Param, Patch, Post, Put, Req, UseGuards } from '@nestjs/common';
import { SessionGuard } from '../auth/session.guard';
import { ok, type AuthenticatedRequest } from '../common/http';
import { CsrfGuard } from '../auth/csrf.guard';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { env } from '../config/env';
import { CHAPTER_NAV_AGGREGATE_DISABLED } from './navigation.service';
import { StructureService } from './structure.service';

@Controller('works/:workId')
@UseGuards(SessionGuard)
export class StructureController {
  constructor(@Inject(StructureService) private readonly service: StructureService) {}

  /** M3c-9 T06：目标字数写入复用聚合开关，关闭时与 /navigation 一样 404 */
  private assertNavMetaEnabled(): void {
    if (!env.CHAPTER_NAV_AGGREGATE) {
      throw new NotFoundException({
        code: CHAPTER_NAV_AGGREGATE_DISABLED,
        message: '章节导航聚合功能未开启'
      });
    }
  }

  @Get('tree')
  async tree(@Req() request: AuthenticatedRequest, @Param('workId') workId: string) {
    return ok(request, await this.service.tree(request.author.id, workId));
  }

  @Post('volumes')
  @UseGuards(CsrfGuard)
  async createVolume(@Req() request: AuthenticatedRequest, @Param('workId') workId: string,
    @Body(new ZodValidationPipe(volumeInputSchema)) input: VolumeInput) {
    return ok(request, await this.service.createVolume(request.author.id, workId, input));
  }

  @Patch('volumes/:volumeId')
  @UseGuards(CsrfGuard)
  async renameVolume(@Req() request: AuthenticatedRequest, @Param('workId') workId: string,
    @Param('volumeId') volumeId: string, @Body(new ZodValidationPipe(volumeInputSchema)) input: VolumeInput) {
    return ok(request, await this.service.renameVolume(request.author.id, workId, volumeId, input));
  }

  @Put('volumes/order')
  @UseGuards(CsrfGuard)
  async reorderVolumes(@Req() request: AuthenticatedRequest, @Param('workId') workId: string,
    @Body(new ZodValidationPipe(reorderRequestSchema)) input: { ordered_ids: string[] }) {
    return ok(request, await this.service.reorderVolumes(request.author.id, workId, input.ordered_ids));
  }

  @Post('volumes/:volumeId/chapters')
  @UseGuards(CsrfGuard)
  async createChapter(@Req() request: AuthenticatedRequest, @Param('workId') workId: string,
    @Param('volumeId') volumeId: string, @Body(new ZodValidationPipe(chapterInputSchema)) input: ChapterInput) {
    return ok(request, await this.service.createChapter(request.author.id, workId, volumeId, input));
  }

  @Patch('chapters/:chapterId')
  @UseGuards(CsrfGuard)
  async renameChapter(@Req() request: AuthenticatedRequest, @Param('workId') workId: string,
    @Param('chapterId') chapterId: string, @Body(new ZodValidationPipe(chapterInputSchema)) input: ChapterInput) {
    return ok(request, await this.service.renameChapter(request.author.id, workId, chapterId, input));
  }

  @Put('volumes/:volumeId/chapters/order')
  @UseGuards(CsrfGuard)
  async reorderChapters(@Req() request: AuthenticatedRequest, @Param('workId') workId: string,
    @Param('volumeId') volumeId: string, @Body(new ZodValidationPipe(reorderRequestSchema)) input: { ordered_ids: string[] }) {
    return ok(request, await this.service.reorderChapters(request.author.id, workId, volumeId, input.ordered_ids));
  }

  @Get('chapters/:chapterId')
  async getChapter(@Req() request: AuthenticatedRequest, @Param('workId') workId: string,
    @Param('chapterId') chapterId: string) {
    return ok(request, await this.service.getChapter(request.author.id, workId, chapterId));
  }

  // M3c-9 T06 目标字数写入（章 / 卷）；字数只读，目标可写，导航不自动改目标
  @Patch('chapters/:chapterId/word-target')
  @UseGuards(CsrfGuard)
  async setChapterWordTarget(@Req() request: AuthenticatedRequest, @Param('workId') workId: string,
    @Param('chapterId') chapterId: string,
    @Body(new ZodValidationPipe(chapterNavWordTargetRequestSchema)) input: ChapterNavWordTargetRequest) {
    this.assertNavMetaEnabled();
    return ok(request, await this.service.setChapterWordTarget(request.author.id, workId, chapterId, input.word_target));
  }

  @Patch('volumes/:volumeId/word-target')
  @UseGuards(CsrfGuard)
  async setVolumeWordTarget(@Req() request: AuthenticatedRequest, @Param('workId') workId: string,
    @Param('volumeId') volumeId: string,
    @Body(new ZodValidationPipe(chapterNavWordTargetRequestSchema)) input: ChapterNavWordTargetRequest) {
    this.assertNavMetaEnabled();
    return ok(request, await this.service.setVolumeWordTarget(request.author.id, workId, volumeId, input.word_target));
  }

  // M3c-9 T02 章节阶段写入（四态）；阶段与发布态分列，本期只开放单章
  @Patch('chapters/:chapterId/stage')
  @UseGuards(CsrfGuard)
  async setChapterStage(@Req() request: AuthenticatedRequest, @Param('workId') workId: string,
    @Param('chapterId') chapterId: string,
    @Body(new ZodValidationPipe(chapterNavStageRequestSchema)) input: ChapterNavStageRequest) {
    this.assertNavMetaEnabled();
    return ok(request, await this.service.setChapterStage(request.author.id, workId, chapterId, input.stage));
  }
}
