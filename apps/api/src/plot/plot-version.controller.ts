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
  UseGuards
} from '@nestjs/common';
import { z } from 'zod';
import {
  createPlotVersionRequestSchema,
  plotVersionDiffQuerySchema,
  rollbackPlotVersionRequestSchema
} from '@storyforge/contracts';
import { SessionGuard } from '../auth/session.guard';
import { CsrfGuard } from '../auth/csrf.guard';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { ok, type AuthenticatedRequest } from '../common/http';
import { PlotVersionService } from './plot-version.service';

type CreatePlotVersionRequest = z.infer<typeof createPlotVersionRequestSchema>;
type PlotVersionDiffQuery = z.infer<typeof plotVersionDiffQuerySchema>;
type RollbackPlotVersionRequest = z.infer<typeof rollbackPlotVersionRequestSchema>;

const VERSION_LIST_MAX = 200;

/**
 * M3c-4 剧情版本接口（T09）：列表、手动建版、对比、回滚。
 */
@Controller()
@UseGuards(SessionGuard)
export class PlotVersionController {
  constructor(@Inject(PlotVersionService) private readonly versions: PlotVersionService) {}

  @Get('works/:workId/plot-tree/versions')
  async listVersions(
    @Req() request: AuthenticatedRequest,
    @Param('workId') workId: string,
    @Query('limit') limit?: string
  ) {
    const parsed = Number(limit ?? 50);
    const take = Number.isInteger(parsed) ? Math.min(Math.max(parsed, 1), VERSION_LIST_MAX) : 50;
    return ok(request, { versions: await this.versions.listVersions(request.author.id, workId, take) });
  }

  @Post('works/:workId/plot-tree/versions')
  @HttpCode(HttpStatus.CREATED)
  @UseGuards(CsrfGuard)
  async createVersion(
    @Req() request: AuthenticatedRequest,
    @Param('workId') workId: string,
    @Body(new ZodValidationPipe(createPlotVersionRequestSchema)) input: CreatePlotVersionRequest
  ) {
    return ok(request, {
      version: await this.versions.createVersion(request.author.id, workId, input.note)
    });
  }

  @Get('works/:workId/plot-tree/versions/:versionNo/diff')
  async diffVersion(
    @Req() request: AuthenticatedRequest,
    @Param('workId') workId: string,
    @Param('versionNo') versionNo: string,
    @Query(new ZodValidationPipe(plotVersionDiffQuerySchema)) query: PlotVersionDiffQuery
  ) {
    return ok(
      request,
      await this.versions.diffVersion(
        request.author.id,
        workId,
        parseVersionNo(versionNo),
        query.against
      )
    );
  }

  @Post('works/:workId/plot-tree/versions/:versionNo/rollback')
  @HttpCode(HttpStatus.OK)
  @UseGuards(CsrfGuard)
  async rollbackVersion(
    @Req() request: AuthenticatedRequest,
    @Param('workId') workId: string,
    @Param('versionNo') versionNo: string,
    @Body(new ZodValidationPipe(rollbackPlotVersionRequestSchema)) input: RollbackPlotVersionRequest
  ) {
    return ok(
      request,
      await this.versions.rollbackVersion(request.author.id, workId, parseVersionNo(versionNo), input)
    );
  }
}

function parseVersionNo(value: string): number {
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed <= 0) throw new NotFoundException('版本不存在');
  return parsed;
}
