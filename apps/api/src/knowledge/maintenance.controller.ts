// W18 T02/T03 知识库维护接口（知识库强化设计-P1P2 §2.2 / §2.3）
//   POST /knowledge/entries/:entryId/merge/undo  撤销合并（30 天内；:entryId 为保留的目标条目）
//   POST /knowledge/maintenance/cleanup-refs     清理失效引用（只删引用关系，dry_run 默认 true）
//   POST /knowledge/maintenance/migrate-structured 旧 structured 分批迁移（dry_run 默认 true）
// 开关 KNOWLEDGE_MERGE_SUGGESTIONS 默认关：关闭时全部端点 404，维护能力不对外暴露。
// 批次 3（灰度计划 §三）：改走运行态开关（作者维度，维护能力属作者知识库、不绑定作品），错误码不变。
import {
  Body,
  Controller,
  HttpCode,
  HttpStatus,
  Inject,
  NotFoundException,
  Param,
  Post,
  Req,
  UseGuards
} from '@nestjs/common';
import type {
  KnowledgeRefCleanupRequest,
  KnowledgeStructuredMigrationRequest
} from '@storyforge/contracts';
import {
  knowledgeRefCleanupRequestSchema,
  knowledgeStructuredMigrationRequestSchema
} from '@storyforge/contracts';
import { CsrfGuard } from '../auth/csrf.guard';
import { SessionGuard } from '../auth/session.guard';
import { ok, type AuthenticatedRequest } from '../common/http';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { RuntimeFlagsService } from '../runtime-flags/runtime-flags.service';
import { KNOWLEDGE_MERGE_DISABLED } from './merge-suggestions.service';
import { KnowledgeMergeActionsService } from './merge-actions.service';
import { KnowledgeStructuredMigrationService } from './structured-migration.service';

@Controller('knowledge')
@UseGuards(SessionGuard)
export class KnowledgeMaintenanceController {
  constructor(
    @Inject(KnowledgeMergeActionsService) private readonly actions: KnowledgeMergeActionsService,
    @Inject(KnowledgeStructuredMigrationService)
    private readonly structuredMigration: KnowledgeStructuredMigrationService,
    @Inject(RuntimeFlagsService) private readonly runtimeFlags: RuntimeFlagsService
  ) {}

  /** 运行态开关判断（RUNTIME_FLAGS_ENABLED=false 时等价 env 直读） */
  private async assertEnabled(request: AuthenticatedRequest): Promise<void> {
    const enabled = await this.runtimeFlags.isEnabled('KNOWLEDGE_MERGE_SUGGESTIONS', {
      authorId: request.author.id
    });
    if (!enabled) {
      throw new NotFoundException({
        code: KNOWLEDGE_MERGE_DISABLED,
        message: '知识库合并功能未开启'
      });
    }
  }

  @Post('entries/:entryId/merge/undo')
  @UseGuards(CsrfGuard)
  @HttpCode(HttpStatus.OK)
  async undo(@Req() request: AuthenticatedRequest, @Param('entryId') entryId: string) {
    await this.assertEnabled(request);
    return ok(request, await this.actions.undo(request.author.id, entryId));
  }

  @Post('maintenance/cleanup-refs')
  @UseGuards(CsrfGuard)
  @HttpCode(HttpStatus.OK)
  async cleanupRefs(
    @Req() request: AuthenticatedRequest,
    @Body(new ZodValidationPipe(knowledgeRefCleanupRequestSchema)) body: KnowledgeRefCleanupRequest
  ) {
    await this.assertEnabled(request);
    return ok(request, await this.actions.cleanupRefs(request.author.id, body));
  }

  // ── W18 T03 旧 structured 分批迁移（dry_run 默认 true） ──

  @Post('maintenance/migrate-structured')
  @UseGuards(CsrfGuard)
  @HttpCode(HttpStatus.OK)
  async migrateStructured(
    @Req() request: AuthenticatedRequest,
    @Body(new ZodValidationPipe(knowledgeStructuredMigrationRequestSchema))
    body: KnowledgeStructuredMigrationRequest
  ) {
    await this.assertEnabled(request);
    return ok(request, await this.structuredMigration.migrate(request.author.id, body));
  }
}
