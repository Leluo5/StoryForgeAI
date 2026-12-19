import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Inject,
  NotFoundException,
  Param,
  Post,
  Query,
  Req,
  Res,
  UseGuards
} from '@nestjs/common';
import type { Response } from 'express';
import { z } from 'zod';
import { restoreWorkBackupRequestSchema } from '@storyforge/contracts';
import { CsrfGuard } from '../auth/csrf.guard';
import { SessionGuard } from '../auth/session.guard';
import { ok, type AuthenticatedRequest } from '../common/http';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { RuntimeFlagsService } from '../runtime-flags/runtime-flags.service';
import { WORK_BACKUP_DISABLED, WorkBackupService } from './work-backup.service';

type RestoreWorkBackupRequest = z.infer<typeof restoreWorkBackupRequestSchema>;

/**
 * W25b F6 §2.13 作品备份接口：
 *   POST /works/:workId/backups                 生成 .sfwork 备份
 *   GET  /works/:workId/backups                 备份历史
 *   GET  /works/:workId/backups/:backupId       状态
 *   GET  /works/:workId/backups/:backupId/download  10 分钟签名地址
 *   GET  /works/:workId/backups/:backupId/file      签名下载（不暴露 file_key）
 *   POST /works/:workId/backups/:backupId/restore   恢复（默认 dry-run）
 * 开关 WORK_BACKUP 默认关：关闭态六端点 404，树导出与既有路径不变。
 * 批次 3（灰度计划 §三）：改走运行态开关，按「作者 + 作品」双约束解析，错误码与响应形状不变。
 */
@Controller()
@UseGuards(SessionGuard)
export class WorkBackupController {
  constructor(
    @Inject(WorkBackupService) private readonly backups: WorkBackupService,
    @Inject(RuntimeFlagsService) private readonly runtimeFlags: RuntimeFlagsService
  ) {}

  /** 运行态开关判断（RUNTIME_FLAGS_ENABLED=false 时等价 env 直读） */
  private async assertEnabled(request: AuthenticatedRequest, workId: string): Promise<void> {
    const enabled = await this.runtimeFlags.isEnabled('WORK_BACKUP', {
      authorId: request.author.id,
      workId
    });
    if (!enabled) {
      throw new NotFoundException({ code: WORK_BACKUP_DISABLED, message: '作品备份功能未开启' });
    }
  }

  @Post('works/:workId/backups')
  @HttpCode(HttpStatus.CREATED)
  @UseGuards(CsrfGuard)
  async create(@Req() request: AuthenticatedRequest, @Param('workId') workId: string) {
    await this.assertEnabled(request, workId);
    return ok(request, { backup: await this.backups.create(request.author.id, workId) });
  }

  @Get('works/:workId/backups')
  async list(@Req() request: AuthenticatedRequest, @Param('workId') workId: string) {
    await this.assertEnabled(request, workId);
    return ok(request, { backups: await this.backups.list(request.author.id, workId) });
  }

  @Get('works/:workId/backups/:backupId')
  async get(
    @Req() request: AuthenticatedRequest,
    @Param('workId') workId: string,
    @Param('backupId') backupId: string
  ) {
    await this.assertEnabled(request, workId);
    return ok(request, { backup: await this.backups.get(request.author.id, workId, backupId) });
  }

  @Get('works/:workId/backups/:backupId/download')
  async download(
    @Req() request: AuthenticatedRequest,
    @Param('workId') workId: string,
    @Param('backupId') backupId: string
  ) {
    await this.assertEnabled(request, workId);
    return ok(request, await this.backups.download(request.author.id, workId, backupId));
  }

  @Get('works/:workId/backups/:backupId/file')
  async file(
    @Req() request: AuthenticatedRequest,
    @Param('workId') workId: string,
    @Param('backupId') backupId: string,
    @Query('expires') expires: string,
    @Query('signature') signature: string,
    @Res() response: Response
  ) {
    await this.assertEnabled(request, workId);
    const result = await this.backups.readFile(workId, backupId, Number(expires), signature ?? '');
    response.setHeader('Content-Type', 'application/zip');
    response.setHeader('Content-Disposition', `attachment; filename="${result.fileName}"`);
    response.send(result.buffer);
  }

  @Post('works/:workId/backups/:backupId/restore')
  @HttpCode(HttpStatus.OK)
  @UseGuards(CsrfGuard)
  async restore(
    @Req() request: AuthenticatedRequest,
    @Param('workId') workId: string,
    @Param('backupId') backupId: string,
    @Body(new ZodValidationPipe(restoreWorkBackupRequestSchema)) input: RestoreWorkBackupRequest
  ) {
    await this.assertEnabled(request, workId);
    return ok(
      request,
      await this.backups.restore(request.author.id, workId, backupId, input.targetWorkId, input.dryRun)
    );
  }
}
