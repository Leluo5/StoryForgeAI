import { ArgumentsHost, Catch, ExceptionFilter, HttpException, HttpStatus, Logger } from '@nestjs/common';
import type { Response } from 'express';
import type { ApiError } from '@storyforge/contracts';
import type { RequestWithId } from './http';

type ErrorCode = ApiError['error']['code'];

const logger = new Logger('HttpEnvelopeFilter');

function errorCode(status: number): ErrorCode {
  if (status === 401) return 'UNAUTHORIZED';
  if (status === 403) return 'FORBIDDEN';
  if (status === 404) return 'NOT_FOUND';
  if (status === 409) return 'CONFLICT';
  if (status === 422) return 'VALIDATION_ERROR';
  if (status === 429) return 'RATE_LIMITED';
  if (status === 502) return 'UPSTREAM_ERROR';
  if (status >= 500) return 'INTERNAL_ERROR';
  return 'BAD_REQUEST';
}

@Catch()
export class HttpEnvelopeFilter implements ExceptionFilter {
  catch(exception: unknown, host: ArgumentsHost): void {
    const context = host.switchToHttp();
    const response = context.getResponse<Response>();
    const request = context.getRequest<RequestWithId>();
    const status = exception instanceof HttpException ? exception.getStatus() : HttpStatus.INTERNAL_SERVER_ERROR;
    const body = exception instanceof HttpException ? exception.getResponse() : undefined;
    const record = body && typeof body === 'object' ? body as Record<string, unknown> : {};
    const message = typeof body === 'string'
      ? body
      : typeof record.message === 'string'
        ? record.message
        : exception instanceof HttpException ? exception.message : 'Internal server error';
    const details = record.details && typeof record.details === 'object'
      ? record.details as Record<string, unknown>
      : (() => {
          // 仅透出业务自定义字段（如 code / existing_id），
          // 跳过 NestJS 标准响应键 message/statusCode/error，避免污染 envelope。
          const STANDARD_KEYS = new Set(['message', 'statusCode', 'error']);
          const extra: Record<string, unknown> = {};
          for (const [key, value] of Object.entries(record)) {
            if (!STANDARD_KEYS.has(key)) extra[key] = value;
          }
          return Object.keys(extra).length > 0 ? extra : undefined;
        })();

    // 06 域批次 5（T5.2）：成本护栏 429（AI_QUOTA_EXCEEDED）补 Retry-After 头，与知识库/鉴权限流同构
    const detailRecord = details as { subcode?: string; retry_after_seconds?: number } | undefined;
    if (status === 429 && detailRecord?.subcode === 'AI_QUOTA_EXCEEDED' && typeof detailRecord.retry_after_seconds === 'number') {
      response.setHeader('Retry-After', String(detailRecord.retry_after_seconds));
    }

    if (!(exception instanceof HttpException)) {
      logger.error(`未捕获异常（兜底 500）：${(exception as Error)?.message ?? exception}`, (exception as Error)?.stack);
    }
    response.status(status).json({
      error: {
        code: errorCode(status),
        message,
        ...(details ? { details } : {})
      },
      request_id: request.requestId
    });
  }
}
