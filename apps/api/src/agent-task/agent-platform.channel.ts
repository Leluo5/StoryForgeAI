import { Inject, Injectable } from '@nestjs/common';
import type { AgentTaskError } from '@storyforge/contracts';
import { AGENT_TASK_ERROR_CODES } from '@storyforge/contracts';
import { AgentChannelRegistry } from '../collab/channel/agent-channel.registry';
import { CollabUpstreamError } from '../collab/channel/collab-upstream.error';
import { classifyPlatformError } from './agent-task.errors';

/** 平台通道所需的 Agent 字段（来自 ai_agents，不含任何凭据） */
export interface PlatformAgentProfile {
  platform: string;
  platform_config?: Record<string, unknown>;
}

export interface PlatformTurnInput {
  authorId: string;
  sessionId: string;
  workId: string | null;
  agent: PlatformAgentProfile;
  /** 已持久化的平台会话标识；为空表示新建平台会话 */
  platformSessionRef: Record<string, unknown>;
  /** 本轮用户消息 */
  instruction: string;
  /** 会话可见上下文快照 */
  context: Record<string, unknown>;
  /** 从模型通道切回平台时带入的本地对话摘要（仅新建平台会话首轮） */
  contextSummary?: string;
}

export type PlatformTurnOutcome =
  | {
      ok: true;
      content: string;
      model: string;
      latencyMs: number;
      platformSessionRef: Record<string, unknown>;
    }
  | { ok: false; error: AgentTaskError };

/**
 * 平台通道适配器（P1-1 / P1-2）。
 * - 复用 collab/channel 既有 Coze / Flowise 适配器（invokeTurn 多轮会话端口），不另起平台客户端；
 * - mock 平台仍属平台通道，返回确定性本地结果且不产生真实平台配额；
 * - 所有平台异常经 classifyPlatformError 归一为 AgentTaskError（仅用量限制可触发回退）。
 */
@Injectable()
export class AgentPlatformChannel {
  constructor(@Inject(AgentChannelRegistry) private readonly registry: AgentChannelRegistry) {}

  async invokeTurn(input: PlatformTurnInput): Promise<PlatformTurnOutcome> {
    try {
      const result = await this.execute(input);
      return { ok: true, ...result };
    } catch (error) {
      return { ok: false, error: classifyPlatformError(error) };
    }
  }

  private async execute(input: PlatformTurnInput): Promise<{
    content: string;
    model: string;
    latencyMs: number;
    platformSessionRef: Record<string, unknown>;
  }> {
    const platform = input.agent.platform;
    if (platform === 'mock') {
      return this.invokeMock(input);
    }
    if (platform !== 'coze' && platform !== 'flowise') {
      throw new CollabUpstreamError(
        `不支持的平台通道：${platform}`,
        false,
        'COLLAB_CHANNEL_NOT_CONFIGURED'
      );
    }
    if (!this.registry.has(platform)) {
      throw new CollabUpstreamError(
        `平台通道未装配：${platform}`,
        false,
        'COLLAB_CHANNEL_NOT_CONFIGURED'
      );
    }
    const channel = this.registry.get(platform);
    if (typeof channel.invokeTurn !== 'function') {
      throw new CollabUpstreamError(
        `平台通道不支持多轮会话：${platform}`,
        false,
        'COLLAB_CHANNEL_NOT_CONFIGURED'
      );
    }

    const config = input.agent.platform_config ?? {};
    const platformSessionRef = pickRefForProvider(input.platformSessionRef, platform);
    const result = await channel.invokeTurn({
      author_id: input.authorId,
      sessionId: input.sessionId,
      ...(input.workId ? { workId: input.workId } : {}),
      ...(readString(config.flowise_chatflow_id) ? { chatflowId: readString(config.flowise_chatflow_id)! } : {}),
      ...(readString(config.bot_id) ? { botId: readString(config.bot_id)! } : {}),
      platformSessionRef,
      instruction: input.instruction,
      context: input.context,
      ...(input.contextSummary ? { contextSummary: input.contextSummary } : {})
    });

    return {
      content: result.rawText,
      model: result.model,
      latencyMs: result.latencyMs,
      platformSessionRef: result.platformSessionRef ?? platformSessionRef
    };
  }

  private async invokeMock(input: PlatformTurnInput): Promise<{
    content: string;
    model: string;
    latencyMs: number;
    platformSessionRef: Record<string, unknown>;
  }> {
    const existing = pickRefForProvider(input.platformSessionRef, 'mock');
    const sessionKey =
      readString(existing.session_id) ?? `mock-${input.sessionId}`;
    const startedAt = Date.now();
    const contextNote = input.contextSummary ? '（已带入本地会话摘要）' : '';
    const instruction = input.instruction.trim();
    const clipped = instruction.length > 500 ? `${instruction.slice(0, 499)}…` : instruction;
    return {
      content: `（Mock 平台通道）已收到任务：${clipped}${contextNote}`,
      model: 'mock',
      latencyMs: Date.now() - startedAt,
      platformSessionRef: { provider: 'mock', session_id: sessionKey }
    };
  }
}

/** 仅传递属于当前平台 provider 的会话标识（旧 ref 的 provider 不一致时视为无会话） */
function pickRefForProvider(
  ref: Record<string, unknown> | undefined,
  provider: string
): Record<string, unknown> {
  if (!ref || typeof ref !== 'object') return {};
  const refProvider = readString(ref.provider);
  if (refProvider && refProvider !== provider) return {};
  return { ...ref };
}

function readString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}
