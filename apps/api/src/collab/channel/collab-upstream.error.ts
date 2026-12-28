import type { CollabErrorCode } from '@storyforge/contracts';

/** 平台上游错误的可读摘要（Agent 任务浮窗 P1-2 错误分类依据；不含凭据） */
export interface CollabUpstreamErrorMeta {
  /** 上游 HTTP 状态码（如有） */
  upstreamStatus?: number;
  /** 平台 Retry-After 秒数（如有） */
  retryAfterSeconds?: number;
  /** 平台业务错误码（如 Coze 响应体 code，如有） */
  upstreamCode?: number;
  /** 是否为网络层失败（fetch 抛错，非超时、非 HTTP 响应） */
  network?: boolean;
}

// F11 通道上游错误：任务处理器据此做 BullMQ 退避决策（F2 §5.1）
// code 一律使用契约错误码，携带脱敏消息，不暴露上游原始响应
export class CollabUpstreamError extends Error {
  readonly upstreamStatus: number | undefined;
  readonly retryAfterSeconds: number | undefined;
  readonly upstreamCode: number | undefined;
  readonly network: boolean | undefined;

  constructor(
    message: string,
    readonly retryable: boolean,
    readonly code: CollabErrorCode,
    meta: CollabUpstreamErrorMeta = {}
  ) {
    super(message);
    this.name = 'CollabUpstreamError';
    this.upstreamStatus = meta.upstreamStatus;
    this.retryAfterSeconds = meta.retryAfterSeconds;
    this.upstreamCode = meta.upstreamCode;
    this.network = meta.network;
  }
}

/** 构造超时错误（可重试） */
export function timeoutError(message: string): CollabUpstreamError {
  return new CollabUpstreamError(message, true, 'COLLAB_UPSTREAM_TIMEOUT');
}

/** 构造上游失败错误（可重试，由调用方视情况收紧） */
export function upstreamFailedError(
  message: string,
  retryable = true,
  meta: CollabUpstreamErrorMeta = {}
): CollabUpstreamError {
  return new CollabUpstreamError(message, retryable, 'COLLAB_UPSTREAM_FAILED', meta);
}

/** 构造网络层失败错误（可重试；与 HTTP 上游失败区分，便于平台错误分类） */
export function networkError(message: string): CollabUpstreamError {
  return new CollabUpstreamError(message, true, 'COLLAB_UPSTREAM_FAILED', { network: true });
}

/** 解析 Retry-After 响应头为秒数（仅接受非负整数/数字） */
export function parseRetryAfterSeconds(value: string | null | undefined): number | undefined {
  if (!value) return undefined;
  const parsed = Number(value.trim());
  if (!Number.isFinite(parsed) || parsed < 0) return undefined;
  return Math.floor(parsed);
}
