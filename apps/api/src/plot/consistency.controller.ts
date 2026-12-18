import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Inject,
  NotFoundException,
  Param,
  Patch,
  Post,
  Query,
  Req,
  UseGuards
} from '@nestjs/common';
import { z } from 'zod';
import {
  consistencyCheckRequestSchema,
  consistencyFindingsQuerySchema,
  consistencyFindingPatchRequestSchema,
  consistencyRunListQuerySchema
} from '@storyforge/contracts';
import { SessionGuard } from '../auth/session.guard';
import { CsrfGuard } from '../auth/csrf.guard';
import { env } from '../config/env';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { ok, type AuthenticatedRequest } from '../common/http';
import { ConsistencyService } from './consistency.service';

// W25a F3 §2.10 一致性检查接口层（设计 §4.4，4 端点 + 忽略统计）。
// 开关：PLOT_CONSISTENCY 关闭时全部端点返回 404（剧情强化设计 §〇 / M3c-11 补口），数据保留。
export const PLOT_CONSISTENCY_DISABLED = 'PLOT_CONSISTENCY_DISABLED';
type ConsistencyCheckRequest = z.infer<typeof consistencyCheckRequestSchema>;
type ConsistencyRunListQuery = z.infer<typeof consistencyRunListQuerySchema>;
type ConsistencyFindingsQuery = z.infer<typeof consistencyFindingsQuerySchema>;
type ConsistencyFindingPatchRequest = z.infer<typeof consistencyFindingPatchRequestSchema>;

@Controller()
@UseGuards(SessionGuard)
export class ConsistencyController {
  constructor(@Inject(ConsistencyService) private readonly consistency: ConsistencyService) {}

  private assertEnabled(): void {
    if (!env.PLOT_CONSISTENCY) {
      throw new NotFoundException({
        code: PLOT_CONSISTENCY_DISABLED,
        message: '一致性检查功能未开启'
      });
    }
  }

  /** 启动一次检查（同步返回；小作品直接返回命中明细） */
  @Post('works/:workId/consistency/check')
  @HttpCode(HttpStatus.CREATED)
  @UseGuards(CsrfGuard)
  async check(
    @Req() request: AuthenticatedRequest,
    @Param('workId') workId: string,
    @Body(new ZodValidationPipe(consistencyCheckRequestSchema)) input: ConsistencyCheckRequest
  ) {
    this.assertEnabled();
    return ok(request, await this.consistency.check(workId, request.author.id, input));
  }

  /** 历史检查（默认最近 20 次，最多 50 次） */
  @Get('works/:workId/consistency/runs')
  async listRuns(
    @Req() request: AuthenticatedRequest,
    @Param('workId') workId: string,
    @Query(new ZodValidationPipe(consistencyRunListQuerySchema)) query: ConsistencyRunListQuery
  ) {
    this.assertEnabled();
    return ok(request, {
      runs: await this.consistency.listRuns(workId, request.author.id, query.limit ?? 20)
    });
  }

  /** 某次检查的结果 */
  @Get('works/:workId/consistency/runs/:runId/findings')
  async listFindings(
    @Req() request: AuthenticatedRequest,
    @Param('workId') workId: string,
    @Param('runId') runId: string,
    @Query(new ZodValidationPipe(consistencyFindingsQuerySchema)) query: ConsistencyFindingsQuery
  ) {
    this.assertEnabled();
    return ok(request, {
      findings: await this.consistency.listFindings(workId, request.author.id, runId, query.status)
    });
  }

  /** 忽略 / 修复：忽略必须带原因 */
  @Patch('works/:workId/consistency/findings/:findingId')
  @UseGuards(CsrfGuard)
  async patchFinding(
    @Req() request: AuthenticatedRequest,
    @Param('workId') workId: string,
    @Param('findingId') findingId: string,
    @Body(new ZodValidationPipe(consistencyFindingPatchRequestSchema)) input: ConsistencyFindingPatchRequest
  ) {
    this.assertEnabled();
    return ok(request, {
      finding: await this.consistency.patchFinding(workId, request.author.id, findingId, input)
    });
  }

  /** 作品级忽略计数（跨 run 保留） */
  @Get('works/:workId/consistency/ignore-stats')
  async ignoreStats(@Req() request: AuthenticatedRequest, @Param('workId') workId: string) {
    this.assertEnabled();
    return ok(request, { stats: await this.consistency.ignoreStats(workId, request.author.id) });
  }
}
