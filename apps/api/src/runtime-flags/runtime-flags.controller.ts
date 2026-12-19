import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Inject,
  NotFoundException,
  Param,
  Post,
  Put,
  Query,
  Req,
  Res,
  UseGuards
} from '@nestjs/common';
import type { Response } from 'express';
import {
  RUNTIME_FLAG_ERROR_CODES,
  runtimeFlagAuditsQuerySchema,
  runtimeFlagForceEnvRequestSchema,
  runtimeFlagReloadRequestSchema,
  runtimeFlagRevokeRequestSchema,
  runtimeFlagUpsertRequestSchema,
  runtimeFlagsLedgerQuerySchema,
  type RuntimeFlagAuditsQuery,
  type RuntimeFlagForceEnvRequest,
  type RuntimeFlagReloadRequest,
  type RuntimeFlagRevokeRequest,
  type RuntimeFlagUpsertRequest,
  type RuntimeFlagsLedgerQuery
} from '@storyforge/contracts';
import { CsrfGuard } from '../auth/csrf.guard';
import { SessionGuard } from '../auth/session.guard';
import { ok, type AuthenticatedRequest } from '../common/http';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { env } from '../config/env';
import { ledgerToCsv } from './runtime-flags.logic';
import { RuntimeFlagsOwnerGuard } from './runtime-flags-owner.guard';
import { RuntimeFlagsService, type RuntimeFlagActor } from './runtime-flags.service';

// 运行态开关端点（技术方案 v1.0 §3.3 / §四 / §5.3）：
//   GET    /api/v1/runtime-flags/effective     当前作者生效快照 + warnings[]
//   GET    /api/v1/runtime-flags/ledger        台账导出（format=json|csv，仅 owner）
//   GET    /api/v1/runtime-flags/audits        审计只读分页（仅 owner）
//   PUT    /api/v1/runtime-flags               写入/更新覆盖（仅 owner）
//   DELETE /api/v1/runtime-flags/:id           吊销（仅 owner）
//   POST   /api/v1/runtime-flags/reload        立即失效并重建（仅 owner）
//   POST   /api/v1/runtime-flags/force-env     本进程强制回 env（仅 owner）
// RUNTIME_FLAGS_ENABLED=false 时全部 404，响应与「端点不存在」一致（回归门槛）。
export const RUNTIME_FLAGS_DISABLED = RUNTIME_FLAG_ERROR_CODES.DISABLED;

@Controller('runtime-flags')
@UseGuards(SessionGuard)
export class RuntimeFlagsController {
  constructor(@Inject(RuntimeFlagsService) private readonly flags: RuntimeFlagsService) {}

  private assertEnabled(): void {
    if (!env.RUNTIME_FLAGS_ENABLED) {
      throw new NotFoundException({
        code: RUNTIME_FLAGS_DISABLED,
        message: '运行态开关未启用（RUNTIME_FLAGS_ENABLED=false）'
      });
    }
  }

  private actor(request: AuthenticatedRequest): RuntimeFlagActor {
    // 能过 OwnerGuard 的作者即 owner；角色串只用于审计留痕
    return { id: request.author.id, role: 'owner' };
  }

  @Get('effective')
  async effective(@Req() request: AuthenticatedRequest) {
    this.assertEnabled();
    return ok(request, await this.flags.getEffective(request.author.id));
  }

  // 台账/审计会暴露其它作者与作品的 uuid，收紧为 owner 可读（effective 仍按作者本人口径开放）
  @Get('ledger')
  @UseGuards(RuntimeFlagsOwnerGuard)
  async ledger(
    @Req() request: AuthenticatedRequest,
    @Query(new ZodValidationPipe(runtimeFlagsLedgerQuerySchema)) query: RuntimeFlagsLedgerQuery,
    @Res({ passthrough: true }) response: Response
  ) {
    this.assertEnabled();
    const rows = await this.flags.ledger();
    if (query.format === 'csv') {
      response.setHeader('Content-Type', 'text/csv; charset=utf-8');
      response.setHeader('Content-Disposition', 'attachment; filename="runtime-flags-ledger.csv"');
      return ledgerToCsv(rows);
    }
    return ok(request, { generated_at: new Date().toISOString(), rows });
  }

  @Get('audits')
  @UseGuards(RuntimeFlagsOwnerGuard)
  async audits(
    @Req() request: AuthenticatedRequest,
    @Query(new ZodValidationPipe(runtimeFlagAuditsQuerySchema)) query: RuntimeFlagAuditsQuery
  ) {
    this.assertEnabled();
    return ok(request, await this.flags.audits(query));
  }

  @Put()
  @UseGuards(CsrfGuard, RuntimeFlagsOwnerGuard)
  async upsert(
    @Req() request: AuthenticatedRequest,
    @Body(new ZodValidationPipe(runtimeFlagUpsertRequestSchema)) input: RuntimeFlagUpsertRequest
  ) {
    this.assertEnabled();
    return ok(request, { row: await this.flags.upsert(input, this.actor(request)) });
  }

  @Delete(':id')
  @HttpCode(HttpStatus.OK)
  @UseGuards(CsrfGuard, RuntimeFlagsOwnerGuard)
  async revoke(
    @Req() request: AuthenticatedRequest,
    @Param('id') id: string,
    @Body(new ZodValidationPipe(runtimeFlagRevokeRequestSchema)) input: RuntimeFlagRevokeRequest
  ) {
    this.assertEnabled();
    return ok(request, { row: await this.flags.revoke(id, input.reason, this.actor(request)) });
  }

  @Post('reload')
  @HttpCode(HttpStatus.OK)
  @UseGuards(CsrfGuard, RuntimeFlagsOwnerGuard)
  async reload(
    @Req() request: AuthenticatedRequest,
    @Body(new ZodValidationPipe(runtimeFlagReloadRequestSchema)) input: RuntimeFlagReloadRequest
  ) {
    this.assertEnabled();
    return ok(request, await this.flags.reload(this.actor(request), input?.reason));
  }

  @Post('force-env')
  @HttpCode(HttpStatus.OK)
  @UseGuards(CsrfGuard, RuntimeFlagsOwnerGuard)
  async forceEnv(
    @Req() request: AuthenticatedRequest,
    @Body(new ZodValidationPipe(runtimeFlagForceEnvRequestSchema)) input: RuntimeFlagForceEnvRequest
  ) {
    this.assertEnabled();
    return ok(request, await this.flags.forceEnv(this.actor(request), input.reason));
  }
}
