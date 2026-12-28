import { randomUUID } from 'node:crypto';
import { Inject, Injectable, Optional } from '@nestjs/common';
import type {
  AgentChannel,
  AgentChannelRequest,
  AgentChannelResult,
  AgentChannelTurnRequest,
  AgentChannelTurnResult
} from '@storyforge/contracts';
import { env as defaultEnv } from '../../config/env';
import { SiteConfigService } from '../../site-config/site-config.service';
import {
  CollabUpstreamError,
  networkError,
  parseRetryAfterSeconds,
  timeoutError,
  upstreamFailedError
} from './collab-upstream.error';

// Flowise 通道所需环境变量子集（便于单测注入替身；显式允许 undefined）
export interface FlowiseChannelEnv {
  FLOWISE_BASE_URL?: string | undefined;
  FLOWISE_API_KEY?: string | undefined;
  COLLAB_HTTP_TIMEOUT_MS?: number | undefined;
}

// F11 Flowise 适配器（F2 §5.1）：POST {FLOWISE_BASE_URL}/api/v1/prediction/{chatflowId}
// 请求头 Bearer 凭据，响应读取 text 字段；JSON 输出交给统一结果校验器（T13）。
// 多轮会话（Agent 任务浮窗 P1-1）：invokeTurn 使用固定 sessionId 维持会话；
// 无会话标识（首轮或从模型通道切回平台后新建平台会话）时生成新的 sessionId 并回传持久化。
@Injectable()
export class FlowiseChannel implements AgentChannel {
  readonly name = 'flowise' as const;

  constructor(
    @Optional() private readonly envProvider: FlowiseChannelEnv = defaultEnv,
    @Inject(SiteConfigService) private readonly siteConfig?: SiteConfigService
  ) {}

  async invoke(request: AgentChannelRequest): Promise<AgentChannelResult> {
    const { baseUrl, apiKey, timeoutMs } = await this.resolveConfig(request.author_id);
    if (!request.chatflowId) {
      throw new CollabUpstreamError('Flowise Chatflow 标识缺失', false, 'COLLAB_CHANNEL_NOT_CONFIGURED');
    }
    const startedAt = Date.now();
    const text = await this.predict(
      baseUrl,
      apiKey,
      timeoutMs,
      request.chatflowId,
      {
        question: request.instruction,
        history: [],
        overrideConfig: {
          // 仅注入请求上下文，不传递任何凭据或敏感键
          sessionId: request.taskId,
          // Flowise 2.x 的 overrideConfig 覆盖键必须是「节点参数名」。
          // 以其它键名（如 systemMessage）发送会被 isParameterEnabled 直接跳过，
          // 导致角色上下文静默丢失（真实链路验证发现）。
          systemMessagePrompt: JSON.stringify({
            workId: request.workId,
            roleContext: request.roleContext,
            citations: request.citations,
            outputFields: request.outputFields
          })
        }
      }
    );
    return { rawText: text, model: 'flowise', latencyMs: Date.now() - startedAt };
  }

  /**
   * 多轮会话调用（Agent 任务浮窗 P1-1）：
   * - 已有 platformSessionRef.session_id → 沿用固定 sessionId 维持平台会话；
   * - 无会话标识（首轮或切回平台）→ 新建平台会话 sessionId 并回传持久化；
   * - 切回平台时通过 contextSummary 带入本地摘要，history 保持为空，不伪造平台历史。
   */
  async invokeTurn(request: AgentChannelTurnRequest): Promise<AgentChannelTurnResult> {
    const { baseUrl, apiKey, timeoutMs } = await this.resolveConfig(request.author_id);
    if (!request.chatflowId) {
      throw new CollabUpstreamError('Flowise Chatflow 标识缺失', false, 'COLLAB_CHANNEL_NOT_CONFIGURED');
    }
    const existingSessionId = readString(request.platformSessionRef?.session_id);
    const platformSessionId = existingSessionId ?? `flowise-${request.sessionId}-${randomUUID().slice(0, 8)}`;
    const startedAt = Date.now();
    const text = await this.predict(baseUrl, apiKey, timeoutMs, request.chatflowId, {
      question: request.instruction,
      history: [],
      overrideConfig: {
        sessionId: platformSessionId,
        systemMessagePrompt: JSON.stringify({
          workId: request.workId ?? null,
          context: request.context ?? {},
          ...(request.contextSummary ? { contextSummary: request.contextSummary } : {})
        })
      }
    });
    return {
      rawText: text,
      model: 'flowise',
      latencyMs: Date.now() - startedAt,
      platformSessionRef: { provider: 'flowise', session_id: platformSessionId }
    };
  }

  /** 读取作者级/站点级平台凭据；未配置抛 COLLAB_CHANNEL_NOT_CONFIGURED */
  private async resolveConfig(authorId: string): Promise<{
    baseUrl: string;
    apiKey: string;
    timeoutMs: number;
  }> {
    // 作者级接管：优先从 site_config 平台凭据读，未命中回退 envProvider（env 兜底）
    const credentials = (await this.siteConfig?.getPlatformCredentials(authorId)) ?? {};
    const flowiseCreds = credentials.flowise ?? {};
    const env = this.envProvider;
    const FLOWISE_BASE_URL = flowiseCreds.base_url ?? env.FLOWISE_BASE_URL;
    const FLOWISE_API_KEY = flowiseCreds.api_key ?? env.FLOWISE_API_KEY;
    const timeoutMs = env.COLLAB_HTTP_TIMEOUT_MS ?? 120_000;
    if (!FLOWISE_BASE_URL || !FLOWISE_API_KEY) {
      throw new CollabUpstreamError('Flowise 通道未配置', false, 'COLLAB_CHANNEL_NOT_CONFIGURED');
    }
    return { baseUrl: FLOWISE_BASE_URL.replace(/\/+$/, ''), apiKey: FLOWISE_API_KEY, timeoutMs };
  }

  private async predict(
    baseUrl: string,
    apiKey: string,
    timeoutMs: number,
    chatflowId: string,
    body: unknown
  ): Promise<string> {
    const url = `${baseUrl}/api/v1/prediction/${encodeURIComponent(chatflowId)}`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      let response: Response;
      try {
        response = await fetch(url, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${apiKey}`,
            'Content-Type': 'application/json'
          },
          body: JSON.stringify(body),
          signal: controller.signal
        });
      } catch (error) {
        if (error instanceof CollabUpstreamError) throw error;
        const isTimeout = error instanceof Error && error.name === 'AbortError';
        if (isTimeout) throw timeoutError(`Flowise 请求超时 ${timeoutMs}ms`);
        throw networkError(`Flowise 请求失败: ${error instanceof Error ? error.message : '未知错误'}`);
      }

      if (!response.ok) {
        const retryAfterSeconds = parseRetryAfterSeconds(response.headers?.get?.('retry-after'));
        throw upstreamFailedError(`Flowise 返回 ${response.status}`, true, {
          upstreamStatus: response.status,
          ...(retryAfterSeconds !== undefined ? { retryAfterSeconds } : {})
        });
      }
      const data = (await response.json()) as { text?: unknown };
      if (typeof data.text !== 'string' || data.text.trim() === '') {
        throw upstreamFailedError('Flowise 响应缺少有效 text');
      }
      return data.text;
    } finally {
      clearTimeout(timer);
    }
  }
}

function readString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value : undefined;
}
