import { describe, expect, it } from 'vitest';
import { ServiceUnavailableException } from '@nestjs/common';
import { AGENT_TASK_ERROR_CODES } from '@storyforge/contracts';
import {
  networkError,
  timeoutError,
  upstreamFailedError
} from '../collab/channel/collab-upstream.error';
import { OpenAiChatError } from '../ai/openai-chat.client';
import {
  classifyPlatformError,
  mapModelProviderError,
  mapModelResolutionError,
  sanitizeAgentTaskMessage
} from './agent-task.errors';

describe('平台错误分类（P1-2）', () => {
  it('超时错误映射为 PLATFORM_TIMEOUT', () => {
    const error = classifyPlatformError(timeoutError('Coze 请求超时 120000ms'));
    expect(error.code).toBe(AGENT_TASK_ERROR_CODES.PLATFORM_TIMEOUT);
    expect(error.channel).toBe('platform');
  });

  it('网络层失败映射为 PLATFORM_NETWORK', () => {
    const error = classifyPlatformError(networkError('fetch failed'));
    expect(error.code).toBe(AGENT_TASK_ERROR_CODES.PLATFORM_NETWORK);
  });

  it('HTTP 429 映射为 PLATFORM_USAGE_LIMITED 并保留 Retry-After 与状态码', () => {
    const error = classifyPlatformError(
      upstreamFailedError('Flowise 返回 429', true, { upstreamStatus: 429, retryAfterSeconds: 30 })
    );
    expect(error).toMatchObject({
      code: AGENT_TASK_ERROR_CODES.PLATFORM_USAGE_LIMITED,
      channel: 'platform',
      upstream_status: 429,
      retry_after: 30
    });
  });

  it('HTTP 401 / 403 映射为 PLATFORM_AUTH_FAILED', () => {
    for (const status of [401, 403]) {
      const error = classifyPlatformError(
        upstreamFailedError(`Coze 返回 ${status}`, true, { upstreamStatus: status })
      );
      expect(error.code).toBe(AGENT_TASK_ERROR_CODES.PLATFORM_AUTH_FAILED);
      expect(error.upstream_status).toBe(status);
    }
  });

  it('HTTP 408 / 504 映射为 PLATFORM_TIMEOUT 且不触发回退', () => {
    for (const status of [408, 504]) {
      const error = classifyPlatformError(
        upstreamFailedError(`Coze 返回 ${status}`, true, { upstreamStatus: status })
      );
      expect(error.code).toBe(AGENT_TASK_ERROR_CODES.PLATFORM_TIMEOUT);
      expect(error.upstream_status).toBe(status);
    }
  });

  it('5xx 与未知业务码一律 PLATFORM_UPSTREAM（未知错误不回退）', () => {
    const http = classifyPlatformError(
      upstreamFailedError('Flowise 返回 502', true, { upstreamStatus: 502 })
    );
    expect(http.code).toBe(AGENT_TASK_ERROR_CODES.PLATFORM_UPSTREAM);
    expect(http.upstream_status).toBe(502);

    const business = classifyPlatformError(
      upstreamFailedError('Coze 检索失败: unknown', true, { upstreamCode: 4999 })
    );
    expect(business.code).toBe(AGENT_TASK_ERROR_CODES.PLATFORM_UPSTREAM);
    expect(business.upstream_status).toBeUndefined();
  });

  it('非通道错误：AbortError 归为超时，其余归为上游错误', () => {
    const abort = new Error('aborted');
    abort.name = 'AbortError';
    expect(classifyPlatformError(abort).code).toBe(AGENT_TASK_ERROR_CODES.PLATFORM_TIMEOUT);
    expect(classifyPlatformError(new Error('boom')).code).toBe(AGENT_TASK_ERROR_CODES.PLATFORM_UPSTREAM);
  });

  it('错误摘要脱敏凭据并截断超长消息', () => {
    const raw =
      '调用失败 Authorization: Bearer abc.def.ghi pat_1234567890abcdef sk-abcdef1234567890 ' +
      'https://api.example.com/v1?api_key=topsecret ' +
      'x'.repeat(600);
    const sanitized = sanitizeAgentTaskMessage(raw);
    expect(sanitized).not.toContain('abc.def.ghi');
    expect(sanitized).not.toContain('pat_1234567890abcdef');
    expect(sanitized).not.toContain('sk-abcdef1234567890');
    expect(sanitized).not.toContain('topsecret');
    expect(sanitized.length).toBeLessThanOrEqual(500);
  });
});

describe('模型错误映射（P1-4）', () => {
  it('解析失败映射为 MODEL_NOT_CONFIGURED 并保留可读消息', () => {
    const cause = new ServiceUnavailableException({
      code: 'MODEL_NOT_CONFIGURED',
      message: '未配置可用模型，已尝试层级：function、work、global'
    });
    const mapped = mapModelResolutionError(cause);
    expect(mapped.code).toBe(AGENT_TASK_ERROR_CODES.MODEL_NOT_CONFIGURED);
    expect(mapped.channel).toBe('model');
    expect(mapped.message).toContain('未配置可用模型');
  });

  it('Provider 未配置映射为 MODEL_NOT_CONFIGURED，其余 Provider 错误映射为 MODEL_PROVIDER_ERROR', () => {
    const notConfigured = mapModelProviderError(
      new OpenAiChatError('凭据缺失', 'NOT_CONFIGURED', false)
    );
    expect(notConfigured.code).toBe(AGENT_TASK_ERROR_CODES.MODEL_NOT_CONFIGURED);

    const rateLimited = mapModelProviderError(
      new OpenAiChatError('cURL 模型上游 429：rate limited', 'RATE_LIMITED', true, 429)
    );
    expect(rateLimited).toMatchObject({
      code: AGENT_TASK_ERROR_CODES.MODEL_PROVIDER_ERROR,
      channel: 'model',
      upstream_status: 429
    });
  });
});
