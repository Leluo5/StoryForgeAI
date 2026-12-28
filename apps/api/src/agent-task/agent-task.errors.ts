import type { AgentTaskError } from '@storyforge/contracts';
import { AGENT_TASK_ERROR_CODES } from '@storyforge/contracts';
import { CollabUpstreamError } from '../collab/channel/collab-upstream.error';
import { OpenAiChatError } from '../ai/openai-chat.client';

/**
 * 浮窗错误摘要与平台错误分类（P1-2）。
 * 口径：
 * - 仅 PLATFORM_USAGE_LIMITED 允许触发模型回退；超时、鉴权、网络、上游与未知错误保持当前通道。
 * - 分类只看通道显式携带的 HTTP 状态与结构化字段，未知业务码一律 PLATFORM_UPSTREAM，不猜测回退。
 * - 错误摘要保留可读状态码 / retry_after，绝不包含平台令牌或模型密钥明文。
 */

const MAX_ERROR_MESSAGE_CHARS = 500;

/** 脱敏并截断错误消息（不含凭据） */
export function sanitizeAgentTaskMessage(raw: string): string {
  let text = (raw ?? '').trim();
  if (!text) return '未知错误';
  text = text
    .replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer [REDACTED]')
    .replace(/\bpat_[A-Za-z0-9_-]{8,}/g, '[REDACTED]')
    .replace(/\bsk-[A-Za-z0-9_-]{8,}/g, '[REDACTED]')
    .replace(/((?:authorization|api[-_]?key|token|secret)\s*[:=]\s*)[^\s,;"']+/gi, '$1[REDACTED]')
    .replace(/([?&](?:token|key|api_key)=)[^&\s]+/gi, '$1[REDACTED]');
  if (text.length > MAX_ERROR_MESSAGE_CHARS) {
    text = `${text.slice(0, MAX_ERROR_MESSAGE_CHARS - 1)}…`;
  }
  return text;
}

export function errorMessageOf(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === 'string') return error;
  return '未知错误';
}

/** 平台通道错误 → 结构化浮窗错误（仅用量限制可触发回退） */
export function classifyPlatformError(error: unknown): AgentTaskError {
  const summary: AgentTaskError = {
    code: AGENT_TASK_ERROR_CODES.PLATFORM_UPSTREAM,
    message: sanitizeAgentTaskMessage(errorMessageOf(error)),
    channel: 'platform'
  };

  if (error instanceof CollabUpstreamError) {
    if (error.upstreamStatus !== undefined) summary.upstream_status = error.upstreamStatus;
    if (error.retryAfterSeconds !== undefined) summary.retry_after = error.retryAfterSeconds;

    if (error.code === 'COLLAB_UPSTREAM_TIMEOUT') {
      summary.code = AGENT_TASK_ERROR_CODES.PLATFORM_TIMEOUT;
      return summary;
    }
    if (error.network) {
      summary.code = AGENT_TASK_ERROR_CODES.PLATFORM_NETWORK;
      return summary;
    }
    const status = error.upstreamStatus;
    if (status === 429) {
      summary.code = AGENT_TASK_ERROR_CODES.PLATFORM_USAGE_LIMITED;
      return summary;
    }
    if (status === 401 || status === 403) {
      summary.code = AGENT_TASK_ERROR_CODES.PLATFORM_AUTH_FAILED;
      return summary;
    }
    if (status === 408 || status === 504) {
      summary.code = AGENT_TASK_ERROR_CODES.PLATFORM_TIMEOUT;
      return summary;
    }
    return summary;
  }

  if (error instanceof Error && error.name === 'AbortError') {
    summary.code = AGENT_TASK_ERROR_CODES.PLATFORM_TIMEOUT;
  }
  return summary;
}

/** 模型解析错误 → 明确未配置（不静默回退到平台/mock） */
export function mapModelResolutionError(error: unknown): AgentTaskError {
  let message = errorMessageOf(error);
  const response = readHttpResponse(error);
  if (response && typeof response.message === 'string' && response.message.trim()) {
    message = response.message;
  }
  return {
    code: AGENT_TASK_ERROR_CODES.MODEL_NOT_CONFIGURED,
    message: sanitizeAgentTaskMessage(message),
    channel: 'model'
  };
}

/** 模型 Provider / cURL 运行时错误 → 结构化错误（模型通道失败不切回平台） */
export function mapModelProviderError(error: unknown): AgentTaskError {
  const isNotConfigured =
    error instanceof OpenAiChatError && error.code === 'NOT_CONFIGURED';
  return {
    code: isNotConfigured
      ? AGENT_TASK_ERROR_CODES.MODEL_NOT_CONFIGURED
      : AGENT_TASK_ERROR_CODES.MODEL_PROVIDER_ERROR,
    message: sanitizeAgentTaskMessage(errorMessageOf(error)),
    channel: 'model',
    ...(error instanceof OpenAiChatError && error.status !== undefined
      ? { upstream_status: error.status }
      : {})
  };
}

/** 读取 Nest HttpException / 普通异常对象上的结构化响应体（如有） */
function readHttpResponse(error: unknown): { code?: unknown; message?: unknown } | undefined {
  if (!error || typeof error !== 'object') return undefined;
  const maybe = error as { getResponse?: () => unknown; response?: unknown };
  let payload: unknown;
  if (typeof maybe.getResponse === 'function') {
    try {
      payload = maybe.getResponse();
    } catch {
      payload = undefined;
    }
  }
  if (payload === undefined) payload = maybe.response;
  if (!payload || typeof payload !== 'object') return undefined;
  return payload as { code?: unknown; message?: unknown };
}
