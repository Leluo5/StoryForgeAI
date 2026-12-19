import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Inject,
  NotFoundException,
  Param,
  Patch,
  Post,
  Put,
  Query,
  Req,
  UseGuards
} from '@nestjs/common';
import { z } from 'zod';
import {
  consistencyCheckRequestSchema,
  consistencyFindingsQuerySchema,
  consistencyFindingPatchRequestSchema,
  consistencyIgnorePutRequestSchema,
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
// W1–W4 缺口 #3：忽略状态三端点另受 PLOT_CONSISTENCY_IGNORES 门禁（默认关，关闭即回到 v1）。
export const PLOT_CONSISTENCY_DISABLED = 'PLOT_CONSISTENCY_DISABLED';
export const PLOT_CONSISTENCY_IGNORES_DISABLED = 'PLOT_CONSISTENCY_IGNORES_DISABLED';
const FINGERPRINT_PATTERN = /^[0-9a-f]{64}$/;
type ConsistencyCheckRequest = z.infer<typeof consistencyCheckRequestSchema>;
type ConsistencyRunListQuery = z.infer<typeof consistencyRunListQuerySchema>;
type ConsistencyFindingsQuery = z.infer<typeof consistencyFindingsQuerySchema>;
type ConsistencyFindingPatchRequest = z.infer<typeof consistencyFindingPatchRequestSchema>;
type ConsistencyIgnorePutRequest = z.infer<typeof consistencyIgnorePutRequestSchema>;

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

  private assertIgnoresEnabled(): void {
    this.assertEnabled();
    if (!env.PLOT_CONSISTENCY_IGNORES) {
      throw new NotFoundException({
        code: PLOT_CONSISTENCY_IGNORES_DISABLED,
        message: '忽略状态持久化未开启'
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

  /** #3 作品级忽略状态（含 resolved，供折叠与解除；不改变 findings 列表语义） */
  @Get('works/:workId/consistency/ignores')
  async listIgnores(@Req() request: AuthenticatedRequest, @Param('workId') workId: string) {
    this.assertIgnoresEnabled();
    return ok(request, { ignores: await this.consistency.listIgnores(workId, request.author.id) });
  }

  /** #3 写入 / 更新忽略状态（按指纹幂等 upsert；置 ignored 必须带原因） */
  @Put('works/:workId/consistency/ignores')
  @HttpCode(HttpStatus.OK)
  @UseGuards(CsrfGuard)
  async putIgnore(
    @Req() request: AuthenticatedRequest,
    @Param('workId') workId: string,
    @Body(new ZodValidationPipe(consistencyIgnorePutRequestSchema)) input: ConsistencyIgnorePutRequest
  ) {
    this.assertIgnoresEnabled();
    return ok(request, { ignore: await this.consistency.putIgnore(workId, request.author.id, input) });
  }

  /** #3 解除忽略（删除状态记录，计数保留） */
  @Delete('works/:workId/consistency/ignores/:fingerprint')
  @HttpCode(HttpStatus.OK)
  @UseGuards(CsrfGuard)
  async deleteIgnore(
    @Req() request: AuthenticatedRequest,
    @Param('workId') workId: string,
    @Param('fingerprint') fingerprint: string
  ) {
    this.assertIgnoresEnabled();
    if (!FINGERPRINT_PATTERN.test(fingerprint)) {
      throw new BadRequestException({ code: 'INVALID_FINGERPRINT', message: '指纹格式不正确' });
    }
    return ok(request, {
      fingerprint,
      removed: await this.consistency.deleteIgnore(workId, request.author.id, fingerprint)
    });
  }
}
