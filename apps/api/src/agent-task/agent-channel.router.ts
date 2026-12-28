import { Injectable } from '@nestjs/common';
import {
  AGENT_TASK_ERROR_CODES,
  isPlatformUsageLimitedError,
  type AgentTaskChannel,
  type AgentTaskChannelSource,
  type AgentTaskError
} from '@storyforge/contracts';
import { sanitizeAgentTaskMessage } from './agent-task.errors';

/** 会话通道状态（对应 agent_task_sessions.channel / channel_source） */
export interface AgentTaskChannelState {
  channel: AgentTaskChannel;
  channel_source: AgentTaskChannelSource;
}

export interface AgentTaskTurnRoute {
  channel: AgentTaskChannel;
}

/** 平台失败路由结果：仅用量限制允许当前轮改走模型并固定后续轮次 */
export type PlatformFailureDecision =
  | {
      action: 'fallback';
      from: 'platform';
      to: 'model';
      channel_source: 'quota_fallback';
      reason: AgentTaskError;
    }
  | {
      action: 'fail';
      error: AgentTaskError;
      next_channel: 'platform';
    };

/** 模型失败路由结果：不回退平台，除非作者手动切换 */
export type ModelFailureDecision = {
  action: 'fail';
  error: AgentTaskError;
  next_channel: 'model';
};

/** 手动切换通道对应的来源标记（会话服务与路由共用） */
export function resolveManualSwitchState(target: AgentTaskChannel): AgentTaskChannelState {
  return {
    channel: target,
    channel_source: target === 'platform' ? 'manual_platform' : 'manual_model'
  };
}

/**
 * 通道路由器（P1-3）。
 * 唯一真源：默认平台、手动模型、手动切回平台、平台限额回退（当前轮即切、后续固定）、
 * 回退后手动切回平台再回退五条路径；模型通道自身失败不自动切回平台。
 * 路由只做决策，不直接调用平台/模型通道（执行与持久化由轮次执行器完成）。
 */
@Injectable()
export class AgentChannelRouter {
  /** 新会话默认通道：平台通道优先 */
  initialChannel(): AgentTaskChannelState {
    return { channel: 'platform', channel_source: 'default_platform' };
  }

  /** 作者手动切换通道（下一轮生效） */
  manualSwitch(target: AgentTaskChannel): AgentTaskChannelState {
    return resolveManualSwitchState(target);
  }

  /** 本轮实际执行通道（按助手消息入队时的通道，不强行改道正在执行的轮次） */
  resolveTurn(channel: AgentTaskChannel): AgentTaskTurnRoute {
    return { channel };
  }

  /** 自动回退后会话状态：当前轮与后续固定模型通道 */
  sessionAfterFallback(): AgentTaskChannelState {
    return { channel: 'model', channel_source: 'quota_fallback' };
  }

  /** 从模型切回平台时需清空旧平台会话标识，改为新建平台会话并带入上下文摘要 */
  shouldResetPlatformSession(previous: AgentTaskChannel, next: AgentTaskChannel): boolean {
    return previous === 'model' && next === 'platform';
  }

  /**
   * 平台执行失败决策：
   * - 只有 PLATFORM_USAGE_LIMITED 触发当前轮改走模型（后续轮次固定模型）；
   * - 其余平台错误（超时/鉴权/网络/上游/未知）保持平台通道并失败。
   */
  decidePlatformFailure(error: AgentTaskError): PlatformFailureDecision {
    if (isPlatformUsageLimitedError(error.code)) {
      return {
        action: 'fallback',
        from: 'platform',
        to: 'model',
        channel_source: 'quota_fallback',
        reason: error
      };
    }
    return { action: 'fail', error, next_channel: 'platform' };
  }

  /** 模型通道自身失败：保持模型通道并返回错误，不自动切回平台 */
  decideModelFailure(error: AgentTaskError): ModelFailureDecision {
    return { action: 'fail', error, next_channel: 'model' };
  }
}

/** 回退时无可用模型的明确错误（不静默改用平台或 mock） */
export function buildFallbackUnavailableError(cause: AgentTaskError): AgentTaskError {
  return {
    code: AGENT_TASK_ERROR_CODES.MODEL_FALLBACK_UNAVAILABLE,
    message: sanitizeAgentTaskMessage(`平台用量受限且无可用模型，自动回退失败：${cause.message}`),
    channel: 'platform',
    ...(cause.upstream_status !== undefined ? { upstream_status: cause.upstream_status } : {})
  };
}
