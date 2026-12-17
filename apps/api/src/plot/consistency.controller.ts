import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Inject,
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
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { ok, type AuthenticatedRequest } from '../common/http';
import { ConsistencyService } from './consistency.service';

// W25a F3 §2.10 一致性检查接口层（设计 §4.4，4 端点 + 忽略统计）。
// 不设灰度开关与 404 门禁（三开关另行确认）；写操作加 CsrfGuard。
type ConsistencyCheckRequest = z.infer<typeof consistencyCheckRequestSchema>;
type ConsistencyRunListQuery = z.infer<typeof consistencyRunListQuerySchema>;
type ConsistencyFindingsQuery = z.infer<typeof consistencyFindingsQuerySchema>;
type ConsistencyFindingPatchRequest = z.infer<typeof consistencyFindingPatchRequestSchema>;

@Controller()
@UseGuards(SessionGuard)
export class ConsistencyController {
  constructor(@Inject(ConsistencyService) private readonly consistency: ConsistencyService) {}

  /** 启动一次检查（同步返回；小作品直接返回命中明细） */
  @Post('works/:workId/consistency/check')
  @HttpCode(HttpStatus.CREATED)
  @UseGuards(CsrfGuard)
  async check(
    @Req() request: AuthenticatedRequest,
    @Param('workId') workId: string,
    @Body(new ZodValidationPipe(consistencyCheckRequestSchema)) input: ConsistencyCheckRequest
  ) {
    return ok(request, await this.consistency.check(workId, request.author.id, input));
  }

  /** 历史检查（默认最近 20 次，最多 50 次） */
  @Get('works/:workId/consistency/runs')
  async listRuns(
    @Req() request: AuthenticatedRequest,
    @Param('workId') workId: string,
    @Query(new ZodValidationPipe(consistencyRunListQuerySchema)) query: ConsistencyRunListQuery
  ) {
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
    return ok(request, {
      finding: await this.consistency.patchFinding(workId, request.author.id, findingId, input)
    });
  }

  /** 作品级忽略计数（跨 run 保留） */
  @Get('works/:workId/consistency/ignore-stats')
  async ignoreStats(@Req() request: AuthenticatedRequest, @Param('workId') workId: string) {
    return ok(request, { stats: await this.consistency.ignoreStats(workId, request.author.id) });
  }
}
