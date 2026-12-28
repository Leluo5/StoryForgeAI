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
  Res,
  UseGuards
} from '@nestjs/common';
import type { Request, Response } from 'express';
import {
  AGENT_TASK_ERROR_CODES,
  appendAgentTaskMessageRequestSchema,
  createAgentTaskSessionRequestSchema,
  generateAgentTaskCandidateRequestSchema,
  listAgentTaskEventsQuerySchema,
  listAgentTaskSessionsQuerySchema,
  switchAgentTaskChannelRequestSchema,
  updateAgentTaskContextRequestSchema,
  type AppendAgentTaskMessageRequest,
  type CreateAgentTaskSessionRequest,
  type GenerateAgentTaskCandidateRequest,
  type ListAgentTaskEventsQuery,
  type ListAgentTaskSessionsQuery,
  type SwitchAgentTaskChannelRequest,
  type UpdateAgentTaskContextRequest
} from '@storyforge/contracts';
import { SessionGuard } from '../auth/session.guard';
import { CsrfGuard } from '../auth/csrf.guard';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { ok, type AuthenticatedRequest } from '../common/http';
import { RuntimeFlagsService } from '../runtime-flags/runtime-flags.service';
import { AgentTaskSessionService } from './agent-task-session.service';
import { AgentTaskCandidateService } from './agent-task-candidate.service';
import { AgentTaskEventsSseService } from './agent-task-events.sse';

/**
 * Agent 任务浮窗会话接口（技术方案 §7 / P4-1）。
 * - 写接口（创建、追加消息、切通道、改上下文、候选生成/确认）受 `AGENT_TASK_WINDOW` 运行态开关门禁：
 *   关闭时返回 404 + `AGENT_TASK_WINDOW_DISABLED`，不产生新任务；
 * - 读接口（列表、详情、事件流）不加门禁，保证关闭开关后旧会话记录仍可读；
 * - 全部挂 SessionGuard，写操作额外挂 CsrfGuard，按作者归属隔离（不匹配统一 404）。
 */
@Controller('agent-task-sessions')
@UseGuards(SessionGuard)
export class AgentTaskController {
  constructor(
    @Inject(AgentTaskSessionService) private readonly sessions: AgentTaskSessionService,
    @Inject(AgentTaskCandidateService) private readonly candidates: AgentTaskCandidateService,
    @Inject(AgentTaskEventsSseService) private readonly eventsSse: AgentTaskEventsSseService,
    @Inject(RuntimeFlagsService) private readonly runtimeFlags: RuntimeFlagsService
  ) {}

  /** 写接口能力门禁：默认关；关闭时拒绝新任务写入，旧记录保持只读可用 */
  private async assertWindowEnabled(authorId: string): Promise<void> {
    const enabled = await this.runtimeFlags.isEnabled('AGENT_TASK_WINDOW', { authorId });
    if (!enabled) {
      throw new NotFoundException({
        code: AGENT_TASK_ERROR_CODES.TASK_WINDOW_DISABLED,
        message: 'Agent 任务浮窗未开启'
      });
    }
  }

  // ── 首次发送：创建会话并提交首轮消息 ──

  @Post()
  @UseGuards(CsrfGuard)
  async createSession(
    @Req() request: AuthenticatedRequest,
    @Body(new ZodValidationPipe(createAgentTaskSessionRequestSchema))
    input: CreateAgentTaskSessionRequest
  ) {
    await this.assertWindowEnabled(request.author.id);
    return ok(request, await this.sessions.createSession(request.author.id, input));
  }

  // ── 任务记录恢复：按作品 / scope / entry / 状态列出会话（只读，不受开关门禁） ──

  @Get()
  async listSessions(
    @Req() request: AuthenticatedRequest,
    @Query(new ZodValidationPipe(listAgentTaskSessionsQuerySchema)) query: ListAgentTaskSessionsQuery
  ) {
    return ok(request, await this.sessions.listSessions(request.author.id, query));
  }

  // ── 会话详情（只读，不受开关门禁） ──

  @Get(':sessionId')
  async getSession(
    @Req() request: AuthenticatedRequest,
    @Param('sessionId') sessionId: string
  ) {
    return ok(request, await this.sessions.getSession(request.author.id, sessionId));
  }

  // ── 追加一轮用户消息 ──

  @Post(':sessionId/messages')
  @HttpCode(HttpStatus.OK)
  @UseGuards(CsrfGuard)
  async appendMessage(
    @Req() request: AuthenticatedRequest,
    @Param('sessionId') sessionId: string,
    @Body(new ZodValidationPipe(appendAgentTaskMessageRequestSchema))
    input: AppendAgentTaskMessageRequest
  ) {
    await this.assertWindowEnabled(request.author.id);
    return ok(request, await this.sessions.appendMessage(request.author.id, sessionId, input));
  }

  // ── 手动切换通道（下一轮生效） ──

  @Patch(':sessionId/channel')
  @UseGuards(CsrfGuard)
  async switchChannel(
    @Req() request: AuthenticatedRequest,
    @Param('sessionId') sessionId: string,
    @Body(new ZodValidationPipe(switchAgentTaskChannelRequestSchema))
    input: SwitchAgentTaskChannelRequest
  ) {
    await this.assertWindowEnabled(request.author.id);
    return ok(request, await this.sessions.switchChannel(request.author.id, sessionId, input));
  }

  // ── 更新可见上下文快照 ──

  @Patch(':sessionId/context')
  @UseGuards(CsrfGuard)
  async updateContext(
    @Req() request: AuthenticatedRequest,
    @Param('sessionId') sessionId: string,
    @Body(new ZodValidationPipe(updateAgentTaskContextRequestSchema))
    input: UpdateAgentTaskContextRequest
  ) {
    await this.assertWindowEnabled(request.author.id);
    return ok(request, await this.sessions.updateContext(request.author.id, sessionId, input));
  }

  // ── 事件流（SSE，只读；支持 after / Last-Event-ID 断线续传） ──

  @Get(':sessionId/events')
  async streamEvents(
    @Req() request: AuthenticatedRequest,
    @Param('sessionId') sessionId: string,
    @Query(new ZodValidationPipe(listAgentTaskEventsQuerySchema)) query: ListAgentTaskEventsQuery,
    @Res() response: Response
  ): Promise<void> {
    const headerCursor = Number(request.headers['last-event-id'] ?? 0);
    const queryCursor = query.after ?? 0;
    const after = Math.max(
      Number.isFinite(queryCursor) ? queryCursor : 0,
      Number.isFinite(headerCursor) ? headerCursor : 0
    );
    await this.eventsSse.handleEvents({
      authorId: request.author.id,
      sessionId,
      request: request as unknown as Request,
      response,
      after
    });
  }

  // ── 生成候选（只读转换 / 重跑） ──

  @Post(':sessionId/candidates')
  @UseGuards(CsrfGuard)
  async generateCandidate(
    @Req() request: AuthenticatedRequest,
    @Param('sessionId') sessionId: string,
    @Body(new ZodValidationPipe(generateAgentTaskCandidateRequestSchema))
    input: GenerateAgentTaskCandidateRequest
  ) {
    await this.assertWindowEnabled(request.author.id);
    return ok(request, await this.candidates.generateCandidate(request.author.id, sessionId, input));
  }

  // ── 确认候选（服务端幂等） ──

  @Post(':sessionId/candidates/:candidateId/confirm')
  @HttpCode(HttpStatus.OK)
  @UseGuards(CsrfGuard)
  async confirmCandidate(
    @Req() request: AuthenticatedRequest,
    @Param('sessionId') sessionId: string,
    @Param('candidateId') candidateId: string
  ) {
    await this.assertWindowEnabled(request.author.id);
    return ok(request, await this.candidates.confirmCandidate(request.author.id, sessionId, candidateId));
  }
}
