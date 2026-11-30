import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Inject,
  Param,
  Post,
  Query,
  Req,
  Res,
  UseGuards
} from '@nestjs/common';
import type { Response } from 'express';
import { z } from 'zod';
import {
  acceptCandidateRequestSchema,
  acceptCandidateResponseSchema,
  selectionRewriteRequestSchema,
  selectionRewriteResponseSchema
} from '@storyforge/contracts';
import { SessionGuard } from '../auth/session.guard';
import { CsrfGuard } from '../auth/csrf.guard';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { ok, type AuthenticatedRequest } from '../common/http';
import { SelectionTaskService } from './selection-task.service';

/** SSE 断线重连游标（`?after_seq=` / Last-Event-ID），可选非负整数 */
const selectionEventsQuerySchema = z.object({
  after_seq: z.coerce.number().int().min(0).optional()
});

/**
 * M-Ed-2 选区 AI 接口层（T18/T19/T20/T21）。
 * 全部挂 SessionGuard；写操作（发起/接受/拒绝/取消）额外挂 CsrfGuard。
 * 统一前缀 `/editor`（由主入口的 `/api/v1` 全局前缀拼接）。
 */
@Controller('editor')
@UseGuards(SessionGuard)
export class SelectionTaskController {
  constructor(@Inject(SelectionTaskService) private readonly selectionTaskService: SelectionTaskService) {}

  /** 发起选区 AI 任务：新建 201、幂等命中 200 */
  @Post('selection-tasks')
  @UseGuards(CsrfGuard)
  async createSelectionTask(
    @Req() request: AuthenticatedRequest,
    @Body(new ZodValidationPipe(selectionRewriteRequestSchema)) input: z.infer<typeof selectionRewriteRequestSchema>,
    @Res({ passthrough: true }) response: Response
  ) {
    const { task_id, created } = await this.selectionTaskService.createTask(request.author.id, input);
    response.status(created ? HttpStatus.CREATED : HttpStatus.OK);
    return ok(request, selectionRewriteResponseSchema.parse({ task_id }));
  }

  /** 任务快照（含已产候选列表） */
  @Get('selection-tasks/:taskId')
  async getSelectionTaskSnapshot(
    @Req() request: AuthenticatedRequest,
    @Param('taskId') taskId: string
  ) {
    return ok(request, await this.selectionTaskService.getSnapshot(request.author.id, taskId));
  }

  /** SSE 进度推送（支持 Last-Event-ID / `?after_seq=` 断线补取） */
  @Get('selection-tasks/:taskId/events')
  async streamSelectionTaskEvents(
    @Req() request: AuthenticatedRequest,
    @Param('taskId') taskId: string,
    @Query(new ZodValidationPipe(selectionEventsQuerySchema)) query: z.infer<typeof selectionEventsQuerySchema>,
    @Res() response: Response
  ): Promise<void> {
    const lastEventId = (request.headers['last-event-id'] as string | undefined) ?? null;
    await this.selectionTaskService.streamEvents({
      authorId: request.author.id,
      taskId,
      // SSE 归属校验需要作品维度；选区任务的 work_id 由服务端按任务反查，此处给空占位
      // 选区任务的 work_id 由服务端按任务反查（service 内已做归属校验），此处仅占位
      workId: '',
      request: request as unknown as import('express').Request,
      response,
      lastEventId,
      ...(query.after_seq != null ? { since: query.after_seq } : {})
    });
  }

  /** 接受候选（物化修订集并写正文）；幂等返回首次结果 */
  @Post('selection-tasks/:taskId/candidates/:candidateId/accept')
  @HttpCode(HttpStatus.OK)
  @UseGuards(CsrfGuard)
  async acceptSelectionCandidate(
    @Req() request: AuthenticatedRequest,
    @Param('taskId') taskId: string,
    @Param('candidateId') candidateId: string,
    @Body(new ZodValidationPipe(acceptCandidateRequestSchema)) input: z.infer<typeof acceptCandidateRequestSchema>
  ) {
    const result = await this.selectionTaskService.acceptCandidate(
      request.author.id,
      taskId,
      candidateId,
      { base_version: input.base_version }
    );
    return ok(request, acceptCandidateResponseSchema.parse(result));
  }

  /** 拒绝候选：零写入（不写事件/修订集/正文/审计），恒 204 */
  @Post('selection-tasks/:taskId/candidates/:candidateId/reject')
  @HttpCode(HttpStatus.NO_CONTENT)
  @UseGuards(CsrfGuard)
  async rejectSelectionCandidate(
    @Req() _request: AuthenticatedRequest,
    @Param('taskId') taskId: string,
    @Param('candidateId') candidateId: string
  ): Promise<void> {
    await this.selectionTaskService.rejectCandidate(_request.author.id, taskId, candidateId);
  }

  /** 取消任务：置 cancelled（已产候选保留但不可再接受），202 */
  @Post('selection-tasks/:taskId/cancel')
  @HttpCode(HttpStatus.ACCEPTED)
  @UseGuards(CsrfGuard)
  async cancelSelectionTask(
    @Req() request: AuthenticatedRequest,
    @Param('taskId') taskId: string
  ) {
    return ok(request, await this.selectionTaskService.cancelTask(request.author.id, taskId));
  }
}
