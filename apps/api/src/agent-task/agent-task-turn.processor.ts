import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { Worker, type Job } from 'bullmq';
import type {
  AgentTaskChannel,
  AgentTaskError,
  AgentTaskMessageStatus,
  AgentTaskScope,
  EffectiveModelResponse
} from '@storyforge/contracts';
import { AGENT_TASK_ERROR_CODES } from '@storyforge/contracts';
import { env } from '../config/env';
import { AuditService } from '../revision/audit.service';
import { AgentTaskEventService } from './agent-task-event.service';
import { AgentChannelRouter, buildFallbackUnavailableError } from './agent-channel.router';
import { AgentPlatformChannel } from './agent-platform.channel';
import { AgentModelChannel } from './agent-model.channel';
import { buildConversationSummary, type AgentTaskHistoryMessage } from './agent-task.prompt';
import {
  AGENT_TASK_TURN_QUEUE_NAME,
  type AgentTaskTurnJobData
} from './agent-task-turn.queue';
import {
  AGENT_TASK_TURN_STORE,
  type AgentTaskMessagePatch,
  type AgentTaskSessionPatch,
  type AgentTaskTurnSnapshot,
  type AgentTaskTurnStorePort
} from './agent-task-turn.store';

/**
 * 轮次执行器（P1-5）。
 * - 消费独立轮次队列：入队后与客户端连接无关，关闭浮窗后照常执行并落库；
 * - 轮次状态 queued → running → streaming → succeeded / failed 全部落库并写会话事件；
 * - 平台通道返回 PLATFORM_USAGE_LIMITED 时按路由决策当前轮改走模型并固定后续轮次；
 *   模型通道自身失败不回退平台；无可用模型时返回 AGENT_MODEL_FALLBACK_UNAVAILABLE；
 * - 并发上限复用 env.AI_TASK_QUEUE_CONCURRENCY。
 */
@Injectable()
export class AgentTaskTurnProcessor {
  private readonly logger = new Logger(AgentTaskTurnProcessor.name);

  constructor(
    @Inject(AGENT_TASK_TURN_STORE) private readonly store: AgentTaskTurnStorePort,
    @Inject(AgentTaskEventService) private readonly events: AgentTaskEventService,
    @Inject(AgentChannelRouter) private readonly router: AgentChannelRouter,
    @Inject(AgentPlatformChannel) private readonly platformChannel: AgentPlatformChannel,
    @Inject(AgentModelChannel) private readonly modelChannel: AgentModelChannel,
    @Optional() @Inject(AuditService) private readonly auditService?: AuditService
  ) {}

  /** 创建消费轮次队列的 Worker（main.ts / worker.ts 启动；并发复用现有全局上限） */
  createWorker(): Worker<AgentTaskTurnJobData> {
    const worker = new Worker<AgentTaskTurnJobData>(
      AGENT_TASK_TURN_QUEUE_NAME,
      (job) => this.process(job),
      {
        connection: { url: env.REDIS_URL, maxRetriesPerRequest: null },
        concurrency: env.AI_TASK_QUEUE_CONCURRENCY
      }
    );
    worker.on('error', (error) => this.logger.error(`AgentTaskTurn Worker error: ${error.message}`));
    return worker;
  }

  async process(job: Job<AgentTaskTurnJobData>): Promise<void> {
    await this.processTurn(job.data);
  }

  /** 执行一轮（独立于客户端连接；可被单测直接调用） */
  async processTurn(data: AgentTaskTurnJobData): Promise<void> {
    const { sessionId, turnNo } = data;
    const snapshot = await this.store.loadTurn(sessionId, turnNo);
    if (!snapshot) return;

    const { session, agent, assistantMessage, history } = snapshot;
    // 幂等：仅 queued（或进程异常中断遗留的 running/streaming）可继续执行
    if (
      assistantMessage.status !== 'queued' &&
      assistantMessage.status !== 'running' &&
      assistantMessage.status !== 'streaming'
    ) {
      return;
    }

    if (session.status === 'cancelled') {
      await this.failTurn(snapshot, {
        code: AGENT_TASK_ERROR_CODES.SESSION_CANCELLED,
        message: '会话已取消，未执行本轮'
      }, {
        channel: startChannelOf(snapshot),
        sessionStatus: 'cancelled'
      });
      return;
    }

    await this.transition(sessionId, assistantMessage.id, turnNo, 'running');
    await this.transition(sessionId, assistantMessage.id, turnNo, 'streaming');

    const startChannel = startChannelOf(snapshot);
    let effectiveChannel: AgentTaskChannel = this.router.resolveTurn(startChannel).channel;
    const priorHistory = history
      .filter((message) => message.turn_no < turnNo)
      .map(toHistoryMessage);
    const currentMessage =
      history.find((message) => message.turn_no === turnNo && message.role === 'user')?.content ?? '';

    let fallbackApplied = false;
    let fallbackResolution: EffectiveModelResponse | undefined;
    let platformSessionRef: Record<string, unknown> | undefined;
    let content = '';
    let modelCatalogId: string | null = null;
    let metadata: Record<string, unknown> = {};

    if (effectiveChannel === 'platform') {
      const hasRef = hasPlatformSessionRef(
        normalizeRecord(session.platform_session_ref),
        agent.platform
      );
      const outcome = await this.platformChannel.invokeTurn({
        authorId: session.author_id,
        sessionId,
        workId: session.work_id,
        agent: { platform: agent.platform, platform_config: agent.platform_config },
        platformSessionRef: normalizeRecord(session.platform_session_ref),
        instruction: currentMessage,
        context: session.context ?? {},
        // 切回平台/首次新建平台会话时带入本地历史摘要，不伪造平台历史
        ...(hasRef
          ? {}
          : (() => {
              const summary = buildConversationSummary(history.map(toHistoryMessage), turnNo);
              return summary ? { contextSummary: summary } : {};
            })())
      });

      if (!outcome.ok) {
        const decision = this.router.decidePlatformFailure(outcome.error);
        if (decision.action === 'fail') {
          await this.failTurn(snapshot, decision.error, { channel: 'platform' });
          return;
        }

        // 仅平台用量限制：当前轮改走模型，后续轮次固定模型
        const resolved = await this.modelChannel.resolveModel(
          session.author_id,
          session.agent_id,
          session.work_id
        );
        if (!resolved.ok) {
          await this.failTurn(snapshot, buildFallbackUnavailableError(resolved.error), {
            channel: 'platform'
          });
          return;
        }

        const fallbackState = this.router.sessionAfterFallback();
        const sessionPatch: AgentTaskSessionPatch = {
          channel: fallbackState.channel,
          channel_source: fallbackState.channel_source
        };
        await this.store.updateSession(sessionId, sessionPatch);
        await this.events.append(sessionId, 'channel_fallback', {
          turn_no: turnNo,
          from: decision.from,
          to: decision.to,
          channel_source: decision.channel_source,
          reason: decision.reason
        });
        await this.recordAudit(session.author_id, session.work_id, sessionId, {
          turn_no: turnNo,
          from: decision.from,
          to: decision.to,
          channel_source: decision.channel_source,
          error_code: decision.reason.code,
          ...(decision.reason.upstream_status !== undefined
            ? { upstream_status: decision.reason.upstream_status }
            : {})
        });
        effectiveChannel = decision.to;
        fallbackApplied = true;
        fallbackResolution = resolved.resolution;
      } else {
        content = outcome.content;
        platformSessionRef = outcome.platformSessionRef;
        metadata = {
          model: outcome.model,
          latency_ms: outcome.latencyMs
        };
      }
    }

    if (effectiveChannel === 'model') {
      let resolution = fallbackResolution;
      if (!resolution) {
        const resolved = await this.modelChannel.resolveModel(
          session.author_id,
          session.agent_id,
          session.work_id
        );
        if (!resolved.ok) {
          await this.failTurn(snapshot, resolved.error, { channel: 'model' });
          return;
        }
        resolution = resolved.resolution;
      }

      const modelOutcome = await this.modelChannel.invokeTurn({
        authorId: session.author_id,
        agent: {
          id: agent.id,
          author_id: agent.author_id,
          model_config: agent.model_config
        },
        scope: session.scope as AgentTaskScope,
        workId: session.work_id,
        chapterId: session.chapter_id,
        context: session.context ?? {},
        history: priorHistory,
        currentMessage,
        resolution
      });

      if (!modelOutcome.ok) {
        const decision = this.router.decideModelFailure(modelOutcome.error);
        await this.failTurn(snapshot, decision.error, {
          channel: 'model',
          modelCatalogId: resolution.model_catalog_id ?? null,
          fallbackApplied
        });
        return;
      }

      content = modelOutcome.content;
      modelCatalogId = modelOutcome.modelCatalogId;
      metadata = {
        model_id: modelOutcome.modelId,
        latency_ms: modelOutcome.latencyMs,
        ...(modelOutcome.usage ? { usage: modelOutcome.usage } : {}),
        ...(fallbackApplied ? { fallback_from: 'platform' } : {})
      };
    }

    // ── 成功：落库最终正文、通道与模型目录 ID，写完成事件与会话 idle 状态 ──
    await this.store.markMessageStatus(assistantMessage.id, 'succeeded', {
      content,
      channel: effectiveChannel,
      model_catalog_id: effectiveChannel === 'model' ? modelCatalogId : null,
      error: null,
      metadata
    });
    await this.store.updateSession(sessionId, {
      status: 'idle',
      ...(effectiveChannel === 'platform' && platformSessionRef
        ? { platform_session_ref: platformSessionRef }
        : {})
    });
    await this.events.append(sessionId, 'message_completed', {
      message_id: assistantMessage.id,
      turn_no: turnNo,
      channel: effectiveChannel,
      model_catalog_id: effectiveChannel === 'model' ? modelCatalogId : null,
      ...(fallbackApplied ? { fallback_from: 'platform' } : {})
    });
    await this.events.append(sessionId, 'session_status', { status: 'idle', turn_no: turnNo });
  }

  /** 状态迁移：落库消息状态并写 message_delta 事件（含 running/streaming） */
  private async transition(
    sessionId: string,
    messageId: string,
    turnNo: number,
    status: AgentTaskMessageStatus
  ): Promise<void> {
    await this.store.markMessageStatus(messageId, status);
    await this.events.append(sessionId, 'message_delta', {
      message_id: messageId,
      turn_no: turnNo,
      status,
      delta: ''
    });
  }

  private async failTurn(
    snapshot: AgentTaskTurnSnapshot,
    error: AgentTaskError,
    options: {
      channel: AgentTaskChannel;
      modelCatalogId?: string | null;
      fallbackApplied?: boolean;
      sessionStatus?: 'failed' | 'cancelled';
    }
  ): Promise<void> {
    const { session, assistantMessage } = snapshot;
    const turnNo = assistantMessage.turn_no;
    const sessionStatus = options.sessionStatus ?? 'failed';
    const patch: AgentTaskMessagePatch = {
      content: '',
      channel: options.channel,
      model_catalog_id: options.channel === 'model' ? options.modelCatalogId ?? null : null,
      error: error as unknown as Record<string, unknown>,
      metadata: options.fallbackApplied ? { fallback_from: 'platform' } : {}
    };
    await this.store.markMessageStatus(assistantMessage.id, 'failed', patch);
    await this.store.updateSession(session.id, { status: sessionStatus });
    await this.events.append(session.id, 'turn_failed', {
      message_id: assistantMessage.id,
      turn_no: turnNo,
      channel: options.channel,
      error
    });
    await this.events.append(session.id, 'session_status', {
      status: sessionStatus,
      turn_no: turnNo
    });
  }

  private async recordAudit(
    authorId: string,
    workId: string | null,
    sessionId: string,
    detail: Record<string, unknown>
  ): Promise<void> {
    if (!this.auditService) return;
    try {
      await this.auditService.record(
        authorId,
        'agent_task_channel_fallback',
        'agent_task_session',
        sessionId,
        detail,
        workId ?? undefined
      );
    } catch (error) {
      this.logger.warn(
        `审计写入失败（不阻断轮次）：session=${sessionId} ${error instanceof Error ? error.message : '未知错误'}`
      );
    }
  }
}

function startChannelOf(snapshot: AgentTaskTurnSnapshot): AgentTaskChannel {
  const raw = snapshot.assistantMessage.channel ?? snapshot.session.channel;
  return raw === 'model' ? 'model' : 'platform';
}

function toHistoryMessage(message: {
  turn_no: number;
  role: string;
  content: string;
  status: string;
}): AgentTaskHistoryMessage {
  return {
    turn_no: message.turn_no,
    role: message.role,
    content: message.content,
    status: message.status
  };
}

function normalizeRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function hasPlatformSessionRef(ref: Record<string, unknown>, platform: string): boolean {
  const provider = typeof ref.provider === 'string' ? ref.provider : undefined;
  if (provider && provider !== platform) return false;
  return (
    (typeof ref.conversation_id === 'string' && ref.conversation_id.trim().length > 0) ||
    (typeof ref.session_id === 'string' && ref.session_id.trim().length > 0)
  );
}
