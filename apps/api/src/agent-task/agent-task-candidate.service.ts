import {
  BadGatewayException,
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  Optional
} from '@nestjs/common';
import {
  AGENT_TASK_ERROR_CODES,
  isAgentTaskSpecializedScope,
  type ConfirmAgentTaskCandidateResponse,
  type EffectiveModelResponse,
  type GenerateAgentTaskCandidateRequest,
  type GenerateAgentTaskCandidateResponse,
  type AgentTaskError,
  type AgentTaskScope
} from '@storyforge/contracts';
import type { AgentTaskSessionEntity } from '../database/agent-task-session.entity';
import type { AgentTaskMessageEntity } from '../database/agent-task-message.entity';
import type { AgentTaskCandidateEntity } from '../database/agent-task-candidate.entity';
import type { AgentEntity } from '../database/agent.entity';
import { AuditService } from '../revision/audit.service';
import { AgentTaskEventService } from './agent-task-event.service';
import { AgentChannelRouter, buildFallbackUnavailableError } from './agent-channel.router';
import { AgentPlatformChannel } from './agent-platform.channel';
import { AgentModelChannel } from './agent-model.channel';
import { AgentTaskGenerationAdapters } from './agent-task.generation-adapters';
import { AgentTaskSpecializedBridge, validateSpecializedDraft } from './agent-task.specialized-bridge';
import { buildConversationSummary, type AgentTaskHistoryMessage } from './agent-task.prompt';
import { sanitizeAgentTaskMessage } from './agent-task.errors';
import { toAgentTaskCandidate } from './agent-task.mappers';
import {
  AgentTaskCandidateInvalidError,
  AGENT_TASK_CANDIDATE_STORE,
  AGENT_TASK_GENERATION_CARRIER,
  type AgentTaskCandidateStorePort,
  type AgentTaskGenerationCarrierPort
} from './agent-task-candidate.types';

/**
 * 候选服务（P2-1 至 P2-4）。
 * - 生成：convert 直接转换来源助手消息（不调用模型）；rerun 按会话当前通道重跑一轮再转换；
 * - 专用任务草案按 scope Schema 校验，失败不创建候选并返回 AGENT_CANDIDATE_INVALID；
 * - 确认：生成任务写入既有修订集 / AI 任务载体；平台通道专用任务调用既有执行器并写入
 *   submission_ref；模型通道（含自动回退）不调用原执行器并标注 AGENT_SPECIALIZED_NOT_EXECUTED；
 * - 幂等：已确认候选重复确认直接返回既有结果，不重复创建载体或提交专用任务；
 * - 候选生成、确认、专用任务提交与未执行标记写入审计，payload 不携带平台或模型凭据。
 */
@Injectable()
export class AgentTaskCandidateService {
  private readonly logger = new Logger(AgentTaskCandidateService.name);

  constructor(
    @Inject(AGENT_TASK_CANDIDATE_STORE) private readonly store: AgentTaskCandidateStorePort,
    @Inject(AgentTaskEventService) private readonly events: AgentTaskEventService,
    @Inject(AgentTaskGenerationAdapters) private readonly adapters: AgentTaskGenerationAdapters,
    @Inject(AgentChannelRouter) private readonly router: AgentChannelRouter,
    @Inject(AgentPlatformChannel) private readonly platformChannel: AgentPlatformChannel,
    @Inject(AgentModelChannel) private readonly modelChannel: AgentModelChannel,
    @Inject(AGENT_TASK_GENERATION_CARRIER) private readonly carrier: AgentTaskGenerationCarrierPort,
    @Inject(AgentTaskSpecializedBridge) private readonly bridge: AgentTaskSpecializedBridge,
    @Optional() @Inject(AuditService) private readonly auditService?: AuditService
  ) {}

  // ── 生成候选 ──

  async generateCandidate(
    authorId: string,
    sessionId: string,
    input: GenerateAgentTaskCandidateRequest
  ): Promise<GenerateAgentTaskCandidateResponse> {
    const session = await this.requireOwnedSession(authorId, sessionId);
    if (session.status === 'cancelled') {
      throw new ConflictException({
        code: AGENT_TASK_ERROR_CODES.SESSION_CANCELLED,
        message: '会话已取消，无法生成候选'
      });
    }

    const sourceMessage = await this.store.loadMessage(sessionId, input.message_id);
    if (!sourceMessage || sourceMessage.role !== 'assistant') {
      throw this.invalid('来源消息不存在或不是助手消息');
    }

    let content = sourceMessage.content;
    let channelUsed = resolveChannel(sourceMessage.channel, session.channel);
    if (input.mode === 'rerun') {
      const rerun = await this.rerunTurn(authorId, session);
      content = rerun.content;
      channelUsed = rerun.channel;
    } else if (sourceMessage.status !== 'succeeded') {
      throw this.invalid('来源消息尚未完成，无法生成候选');
    }

    const scope = session.scope as AgentTaskScope;
    let kind: 'generation' | 'specialized_draft';
    let payload: Record<string, unknown>;

    if (isAgentTaskSpecializedScope(scope)) {
      kind = 'specialized_draft';
      try {
        const draft = validateSpecializedDraft(scope, content);
        const notExecuted = channelUsed === 'model';
        payload = {
          draft,
          channel_at_generation: channelUsed,
          not_executed: notExecuted,
          ...(notExecuted ? { not_executed_code: AGENT_TASK_ERROR_CODES.SPECIALIZED_NOT_EXECUTED } : {})
        };
      } catch (error) {
        throw this.translateInvalid(error);
      }
    } else {
      kind = 'generation';
      const adapter = this.adapters.get(scope);
      if (!adapter) throw this.invalid(`不支持的生成任务类型：${scope}`);
      try {
        payload = adapter.convert({ session, sourceMessage, content, mode: input.mode, channel: channelUsed });
      } catch (error) {
        throw this.translateInvalid(error);
      }
    }

    const created = await this.store.createCandidate({
      session_id: sessionId,
      source_message_id: sourceMessage.id,
      mode: input.mode,
      kind,
      scope,
      payload
    });

    await this.events.append(sessionId, 'candidate_created', {
      candidate_id: created.id,
      kind,
      scope,
      mode: input.mode,
      source_message_id: sourceMessage.id,
      ...(kind === 'specialized_draft'
        ? {
            not_executed: payload.not_executed === true,
            ...(payload.not_executed_code ? { not_executed_code: payload.not_executed_code } : {})
          }
        : {})
    });
    await this.audit(authorId, 'agent_task_candidate_created', 'agent_task_candidate', created.id, {
      session_id: sessionId,
      source_message_id: sourceMessage.id,
      kind,
      scope,
      mode: input.mode,
      ...(payload.not_executed === true ? { not_executed: true } : {})
    }, session.work_id);

    return { candidate: toAgentTaskCandidate(created) };
  }

  // ── 确认候选 ──

  async confirmCandidate(
    authorId: string,
    sessionId: string,
    candidateId: string
  ): Promise<ConfirmAgentTaskCandidateResponse> {
    const session = await this.requireOwnedSession(authorId, sessionId);
    if (session.status === 'cancelled') {
      throw new ConflictException({
        code: AGENT_TASK_ERROR_CODES.SESSION_CANCELLED,
        message: '会话已取消，无法确认候选'
      });
    }

    const candidate = await this.store.findCandidate(sessionId, candidateId);
    if (!candidate) {
      throw new NotFoundException({
        code: AGENT_TASK_ERROR_CODES.CANDIDATE_INVALID,
        message: '候选不存在'
      });
    }
    if (candidate.status === 'confirmed') {
      return { candidate: toAgentTaskCandidate(candidate) };
    }
    if (candidate.status === 'failed') {
      throw new ConflictException({
        code: AGENT_TASK_ERROR_CODES.CANDIDATE_INVALID,
        message: '候选已失败，不可确认'
      });
    }

    const payload = normalizeRecord(candidate.payload);
    if (candidate.kind === 'specialized_draft') {
      return this.confirmSpecialized(authorId, session, candidate, payload);
    }
    return this.confirmGeneration(authorId, session, candidate, payload);
  }

  private async confirmSpecialized(
    authorId: string,
    session: AgentTaskSessionEntity,
    candidate: AgentTaskCandidateEntity,
    payload: Record<string, unknown>
  ): Promise<ConfirmAgentTaskCandidateResponse> {
    // 模型通道（含自动回退）确认：不调用原专用执行器，仅保存模型替代草案并显式标注
    if (session.channel === 'model') {
      const nextPayload = {
        ...payload,
        not_executed: true,
        not_executed_code: AGENT_TASK_ERROR_CODES.SPECIALIZED_NOT_EXECUTED
      };
      const updated = await this.store.saveCandidate({
        ...candidate,
        status: 'confirmed',
        confirmed_by: authorId,
        confirmed_at: new Date(),
        payload: nextPayload,
        submission_ref: {
          executed: false,
          code: AGENT_TASK_ERROR_CODES.SPECIALIZED_NOT_EXECUTED
        }
      });
      await this.events.append(session.id, 'candidate_confirmed', {
        candidate_id: candidate.id,
        kind: 'specialized_draft',
        scope: candidate.scope,
        mode: candidate.mode,
        not_executed: true,
        code: AGENT_TASK_ERROR_CODES.SPECIALIZED_NOT_EXECUTED
      });
      await this.audit(authorId, 'agent_task_candidate_confirmed', 'agent_task_candidate', candidate.id, {
        session_id: session.id,
        kind: 'specialized_draft',
        scope: candidate.scope,
        mode: candidate.mode,
        not_executed: true
      }, session.work_id);
      await this.audit(authorId, 'agent_task_specialized_not_executed', 'agent_task_candidate', candidate.id, {
        session_id: session.id,
        scope: candidate.scope,
        code: AGENT_TASK_ERROR_CODES.SPECIALIZED_NOT_EXECUTED
      }, session.work_id);
      return { candidate: toAgentTaskCandidate(updated) };
    }

    const draft = normalizeRecord(payload.draft);
    if (Object.keys(draft).length === 0) {
      throw this.invalid('专用任务草案内容缺失，无法确认');
    }
    let submissionRef: Record<string, unknown>;
    try {
      submissionRef = await this.bridge.execute({
        authorId,
        session,
        candidateId: candidate.id,
        scope: candidate.scope as AgentTaskScope,
        draft
      });
    } catch (error) {
      throw this.translateInvalid(error);
    }

    const updated = await this.store.saveCandidate({
      ...candidate,
      status: 'confirmed',
      confirmed_by: authorId,
      confirmed_at: new Date(),
      payload: { ...payload, not_executed: false },
      submission_ref: submissionRef
    });
    await this.events.append(session.id, 'candidate_confirmed', {
      candidate_id: candidate.id,
      kind: 'specialized_draft',
      scope: candidate.scope,
      mode: candidate.mode,
      not_executed: false,
      submission_ref: submissionRef
    });
    await this.audit(authorId, 'agent_task_candidate_confirmed', 'agent_task_candidate', candidate.id, {
      session_id: session.id,
      kind: 'specialized_draft',
      scope: candidate.scope,
      mode: candidate.mode,
      not_executed: false
    }, session.work_id);
    await this.audit(authorId, 'agent_task_specialized_submitted', 'agent_task_candidate', candidate.id, {
      session_id: session.id,
      scope: candidate.scope,
      submission_ref: submissionRef
    }, session.work_id);
    return { candidate: toAgentTaskCandidate(updated) };
  }

  private async confirmGeneration(
    authorId: string,
    session: AgentTaskSessionEntity,
    candidate: AgentTaskCandidateEntity,
    payload: Record<string, unknown>
  ): Promise<ConfirmAgentTaskCandidateResponse> {
    let carrierResult: { ai_task_id?: string | null; revision_set_id?: string | null };
    try {
      carrierResult = await this.carrier.write({ authorId, session, candidate, payload });
    } catch (error) {
      throw this.translateInvalid(error);
    }

    const updated = await this.store.saveCandidate({
      ...candidate,
      status: 'confirmed',
      confirmed_by: authorId,
      confirmed_at: new Date(),
      ai_task_id: carrierResult.ai_task_id ?? null,
      revision_set_id: carrierResult.revision_set_id ?? null
    });
    await this.events.append(session.id, 'candidate_confirmed', {
      candidate_id: candidate.id,
      kind: 'generation',
      scope: candidate.scope,
      mode: candidate.mode,
      ai_task_id: updated.ai_task_id,
      revision_set_id: updated.revision_set_id
    });
    await this.audit(authorId, 'agent_task_candidate_confirmed', 'agent_task_candidate', candidate.id, {
      session_id: session.id,
      kind: 'generation',
      scope: candidate.scope,
      mode: candidate.mode,
      ai_task_id: updated.ai_task_id,
      revision_set_id: updated.revision_set_id
    }, session.work_id);
    return { candidate: toAgentTaskCandidate(updated) };
  }

  // ── 重新调用 Agent（按当前会话通道重跑一轮，不写入新消息） ──

  private async rerunTurn(
    authorId: string,
    session: AgentTaskSessionEntity
  ): Promise<{ content: string; channel: 'platform' | 'model' }> {
    const agent = await this.store.loadAgent(session.agent_id);
    if (!agent) {
      throw new NotFoundException({
        code: AGENT_TASK_ERROR_CODES.AGENT_NOT_FOUND,
        message: 'Agent 不存在'
      });
    }
    const messages = await this.store.listMessages(session.id);
    const history = messages.map(toHistoryMessage);
    const instruction = '请基于任务上下文与已有对话，重新生成一版可直接使用的输出。';
    const channel = session.channel === 'model' ? 'model' : 'platform';

    if (channel === 'platform') {
      const platformRef = normalizeRecord(session.platform_session_ref);
      const hasRef = hasPlatformSessionRef(platformRef, agent.platform);
      const summary = hasRef ? undefined : buildConversationSummary(history, session.last_turn_no + 1);
      const outcome = await this.platformChannel.invokeTurn({
        authorId,
        sessionId: session.id,
        workId: session.work_id,
        agent: { platform: agent.platform, platform_config: agent.platform_config },
        platformSessionRef: platformRef,
        instruction,
        context: normalizeRecord(session.context),
        ...(summary ? { contextSummary: summary } : {})
      });
      if (outcome.ok) {
        await this.store.updateSession(session.id, { platform_session_ref: outcome.platformSessionRef });
        return { content: outcome.content, channel: 'platform' };
      }
      const decision = this.router.decidePlatformFailure(outcome.error);
      if (decision.action === 'fail') throw this.channelError(decision.error);

      const resolved = await this.modelChannel.resolveModel(session.author_id, session.agent_id, session.work_id);
      if (!resolved.ok) throw this.channelError(buildFallbackUnavailableError(resolved.error));

      const fallback = this.router.sessionAfterFallback();
      await this.store.updateSession(session.id, {
        channel: fallback.channel,
        channel_source: fallback.channel_source
      });
      await this.events.append(session.id, 'channel_fallback', {
        turn_no: session.last_turn_no + 1,
        from: decision.from,
        to: decision.to,
        channel_source: decision.channel_source,
        reason: decision.reason
      });
      await this.audit(authorId, 'agent_task_channel_fallback', 'agent_task_session', session.id, {
        mode: 'candidate_rerun',
        from: decision.from,
        to: decision.to,
        channel_source: decision.channel_source,
        error_code: decision.reason.code
      }, session.work_id);
      const content = await this.invokeModel(session, agent, history, instruction, resolved.resolution);
      return { content, channel: 'model' };
    }

    const resolved = await this.modelChannel.resolveModel(session.author_id, session.agent_id, session.work_id);
    if (!resolved.ok) throw this.channelError(resolved.error);
    const content = await this.invokeModel(session, agent, history, instruction, resolved.resolution);
    return { content, channel: 'model' };
  }

  private async invokeModel(
    session: AgentTaskSessionEntity,
    agent: AgentEntity,
    history: AgentTaskHistoryMessage[],
    instruction: string,
    resolution: EffectiveModelResponse
  ): Promise<string> {
    const outcome = await this.modelChannel.invokeTurn({
      authorId: session.author_id,
      agent: { id: agent.id, author_id: agent.author_id, model_config: agent.model_config },
      scope: session.scope as AgentTaskScope,
      workId: session.work_id,
      chapterId: session.chapter_id,
      context: normalizeRecord(session.context),
      history,
      currentMessage: instruction,
      resolution
    });
    if (!outcome.ok) {
      const decision = this.router.decideModelFailure(outcome.error);
      throw this.channelError(decision.error);
    }
    return outcome.content;
  }

  // ── 内部辅助 ──

  private async requireOwnedSession(authorId: string, sessionId: string): Promise<AgentTaskSessionEntity> {
    const session = await this.store.loadOwnedSession(authorId, sessionId);
    if (!session) {
      throw new NotFoundException({
        code: AGENT_TASK_ERROR_CODES.SESSION_NOT_FOUND,
        message: '会话不存在'
      });
    }
    return session;
  }

  private invalid(message: string): BadRequestException {
    return new BadRequestException({
      code: AGENT_TASK_ERROR_CODES.CANDIDATE_INVALID,
      message
    });
  }

  private translateInvalid(error: unknown): BadRequestException {
    if (error instanceof AgentTaskCandidateInvalidError) return this.invalid(error.message);
    throw error;
  }

  private channelError(error: AgentTaskError): BadGatewayException {
    return new BadGatewayException({
      code: error.code,
      message: sanitizeAgentTaskMessage(error.message),
      ...(error.channel ? { channel: error.channel } : {}),
      ...(error.retry_after !== undefined ? { retry_after: error.retry_after } : {}),
      ...(error.upstream_status !== undefined ? { upstream_status: error.upstream_status } : {})
    });
  }

  private async audit(
    actorId: string,
    action: string,
    targetType: string,
    targetId: string,
    detail: Record<string, unknown>,
    workId: string | null
  ): Promise<void> {
    if (!this.auditService) return;
    try {
      await this.auditService.record(actorId, action, targetType, targetId, detail, workId ?? undefined);
    } catch (error) {
      this.logger.warn(
        `审计写入失败（不阻断候选）：action=${action} target=${targetId} ${error instanceof Error ? error.message : '未知错误'}`
      );
    }
  }
}

function normalizeRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function resolveChannel(messageChannel: unknown, sessionChannel: unknown): 'platform' | 'model' {
  if (messageChannel === 'model' || sessionChannel === 'model') return 'model';
  return 'platform';
}

function toHistoryMessage(message: AgentTaskMessageEntity): AgentTaskHistoryMessage {
  return {
    turn_no: message.turn_no,
    role: message.role,
    content: message.content,
    status: message.status
  };
}

function hasPlatformSessionRef(ref: Record<string, unknown>, platform: string): boolean {
  const provider = typeof ref.provider === 'string' ? ref.provider : undefined;
  if (provider && provider !== platform) return false;
  return (
    (typeof ref.conversation_id === 'string' && ref.conversation_id.trim().length > 0) ||
    (typeof ref.session_id === 'string' && ref.session_id.trim().length > 0)
  );
}
