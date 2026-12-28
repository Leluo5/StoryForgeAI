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

// Coze 通道所需环境变量子集（便于单测注入替身；显式允许 undefined）
export interface CozeChannelEnv {
  COZE_API_BASE?: string | undefined;
  COZE_PAT?: string | undefined;
  COZE_BOT_ID?: string | undefined;
  COLLAB_HTTP_TIMEOUT_MS?: number | undefined;
}

interface CozeChatResponse {
  code?: number;
  msg?: string;
  data?: {
    // v3 返回 id 作为 chat_id
    id?: string;
    chat_id?: string;
    conversation_id?: string;
  };
}

interface CozeRetrieveResponse {
  code?: number;
  msg?: string;
  data?: {
    status?: string;
  };
}

interface CozeMessageListResponse {
  code?: number;
  msg?: string;
  data?: Array<{
    role?: string;
    type?: string;
    content?: string;
    content_type?: string;
  }>;
}

// F11 Coze 适配器（F2 §5.1）：
//   POST {COZE_API_BASE}/v3/chat 发起 → 轮询 GET /v3/chat/retrieve → completed 后
//   GET /v3/chat/message/list 取 assistant answer 文本。
// 说明（真实链路校准）：Coze v3 的 retrieve 为 GET + query 参数且不返回消息体；
// 消息需单独调 message/list。路径前缀是 /v3 而非 /open_api/v3。
// JSON 输出交给统一结果校验器（T13）。Coze 与 Flowise 并存，可回退。
// 多轮会话（Agent 任务浮窗 P1-1）：invokeTurn 优先沿用已持久化的 conversation_id；
// 首轮无会话标识时由 Coze 创建并回传 conversation_id 供后续轮次复用。
@Injectable()
export class CozeChannel implements AgentChannel {
  readonly name = 'coze' as const;
  private static readonly POLL_INTERVAL_MS = 1_000;

  constructor(
    @Optional() private readonly envProvider: CozeChannelEnv = defaultEnv,
    @Inject(SiteConfigService) private readonly siteConfig?: SiteConfigService
  ) {}

  async invoke(request: AgentChannelRequest): Promise<AgentChannelResult> {
    const { base, pat, botId, timeoutMs } = await this.resolveConfig(request.author_id);
    const startedAt = Date.now();
    const deadline = Date.now() + timeoutMs;

    // 1) 发起对话
    // 注意：auto_save_history=false 时 Coze 强制要求 stream=true，这里不传该字段以保持同步轮询。
    const body = {
      bot_id: botId,
      user_id: `storyforge-${request.workId}`,
      stream: false,
      additional_messages: [
        {
          role: 'user',
          content: JSON.stringify({
            instruction: request.instruction,
            workId: request.workId,
            roleContext: request.roleContext,
            citations: request.citations,
            outputFields: request.outputFields,
            // 把结果契约一并告知 Bot：仅靠 instruction 无法约束 Bot 的输出结构与长度
            outputContract: {
              format:
                '只输出一个 JSON 对象，顶层仅允许 fields（可选 notes）；fields 的键必须与 outputFields 完全一致，禁止翻译或增减',
              maxChars: { identity: 80, personality: 2000, experience: 20000 }
            }
          }),
          content_type: 'text'
        }
      ]
    };

    const { text } = await this.runChat(base, pat, body, deadline, timeoutMs);
    return { rawText: text, model: 'coze', latencyMs: Date.now() - startedAt };
  }

  /**
   * 多轮会话调用（Agent 任务浮窗 P1-1）：
   * - 已有 platformSessionRef.conversation_id → 作为 conversation_id 传入以延续平台会话；
   * - 无会话标识（首轮或从模型通道切回平台后新建平台会话）→ 由 Coze 新建并回传；
   * - 切回平台时调用方已通过 contextSummary 带入本地会话摘要，不伪造平台历史。
   */
  async invokeTurn(request: AgentChannelTurnRequest): Promise<AgentChannelTurnResult> {
    const { base, pat, botId, timeoutMs } = await this.resolveConfig(request.author_id, request.botId);
    const startedAt = Date.now();
    const deadline = Date.now() + timeoutMs;

    const previousConversationId = readString(request.platformSessionRef?.conversation_id);
    const payload: Record<string, unknown> = {
      instruction: request.instruction,
      workId: request.workId ?? null,
      context: request.context ?? {}
    };
    if (request.contextSummary) payload.contextSummary = request.contextSummary;

    const body: Record<string, unknown> = {
      bot_id: botId,
      user_id: `storyforge-${request.workId ?? request.author_id}`,
      stream: false,
      additional_messages: [
        {
          role: 'user',
          content: JSON.stringify(payload),
          content_type: 'text'
        }
      ]
    };
    if (previousConversationId) body.conversation_id = previousConversationId;

    const { text, conversationId } = await this.runChat(base, pat, body, deadline, timeoutMs);
    return {
      rawText: text,
      model: 'coze',
      latencyMs: Date.now() - startedAt,
      platformSessionRef: { provider: 'coze', conversation_id: conversationId }
    };
  }

  /** 读取作者级/站点级平台凭据；未配置抛 COLLAB_CHANNEL_NOT_CONFIGURED */
  private async resolveConfig(
    authorId: string,
    botIdOverride?: string
  ): Promise<{
    base: string;
    pat: string;
    botId: string;
    timeoutMs: number;
  }> {
    // 作者级接管：优先从 site_config 平台凭据读，未命中回退 envProvider（env 兜底）
    const credentials = (await this.siteConfig?.getPlatformCredentials(authorId)) ?? {};
    const cozeCreds = credentials.coze ?? {};
    const env = this.envProvider;
    const COZE_API_BASE = cozeCreds.base_url ?? env.COZE_API_BASE;
    const COZE_PAT = cozeCreds.pat ?? env.COZE_PAT;
    // Bot 标识：Agent 级配置优先（非敏感标识），否则回落 env 兜底
    const COZE_BOT_ID = botIdOverride ?? env.COZE_BOT_ID;
    const COLLAB_HTTP_TIMEOUT_MS = env.COLLAB_HTTP_TIMEOUT_MS ?? 120_000;
    if (!COZE_API_BASE || !COZE_PAT || !COZE_BOT_ID) {
      throw new CollabUpstreamError('Coze 通道未配置', false, 'COLLAB_CHANNEL_NOT_CONFIGURED');
    }
    return {
      base: COZE_API_BASE.replace(/\/+$/, ''),
      pat: COZE_PAT,
      botId: COZE_BOT_ID,
      timeoutMs: COLLAB_HTTP_TIMEOUT_MS
    };
  }

  /** 发起对话 → 轮询检索 → 取 assistant answer；成功返回文本与平台 conversation_id */
  private async runChat(
    base: string,
    pat: string,
    body: unknown,
    deadline: number,
    timeoutMs: number
  ): Promise<{ text: string; conversationId: string }> {
    const chat = await this.post<CozeChatResponse>(`${base}/v3/chat`, body, pat, deadline);

    const chatId = chat.data?.id ?? chat.data?.chat_id;
    const conversationId = chat.data?.conversation_id;
    if (!chatId || !conversationId) {
      throw upstreamFailedError('Coze 未返回 chat_id', true, {
        ...(chat.code !== undefined ? { upstreamCode: chat.code } : {})
      });
    }

    const query = `conversation_id=${encodeURIComponent(conversationId)}&chat_id=${encodeURIComponent(chatId)}`;

    // 2) 轮询检索状态（GET + query）
    while (Date.now() < deadline) {
      const retrieved = await this.get<CozeRetrieveResponse>(
        `${base}/v3/chat/retrieve?${query}`,
        pat,
        deadline
      );

      if (retrieved.code !== 0) {
        throw upstreamFailedError(`Coze 检索失败: ${retrieved.msg ?? '未知'}`, true, {
          ...(typeof retrieved.code === 'number' ? { upstreamCode: retrieved.code } : {})
        });
      }
      const status = retrieved.data?.status;

      if (status === 'completed') {
        const text = await this.fetchAnswer(base, query, pat, deadline);
        return { text, conversationId };
      }
      if (status === 'failed' || status === 'error') {
        throw upstreamFailedError('Coze 任务失败');
      }
      if (status === 'requires_action') {
        throw upstreamFailedError('Coze 需要额外动作，暂不支持');
      }

      // 尚未完成：等待后继续轮询
      await this.sleep(CozeChannel.POLL_INTERVAL_MS);
    }

    throw timeoutError(`Coze 请求超时 ${timeoutMs}ms`);
  }

  /** completed 后取消息列表中的 assistant answer 文本（多个 answer 拼接） */
  private async fetchAnswer(base: string, query: string, pat: string, deadline: number): Promise<string> {
    const listed = await this.get<CozeMessageListResponse>(
      `${base}/v3/chat/message/list?${query}`,
      pat,
      deadline
    );
    if (listed.code !== 0) {
      throw upstreamFailedError(`Coze 消息列表失败: ${listed.msg ?? '未知'}`, true, {
        ...(typeof listed.code === 'number' ? { upstreamCode: listed.code } : {})
      });
    }
    const answer = (listed.data ?? [])
      .filter((m) => m.role === 'assistant' && m.type === 'answer' && typeof m.content === 'string')
      .map((m) => m.content as string)
      .join('\n')
      .trim();
    if (answer === '') {
      throw upstreamFailedError('Coze 完成但无有效文本');
    }
    return answer;
  }

  private async get<T>(url: string, pat: string, deadline: number): Promise<T> {
    return this.request<T>(url, { method: 'GET', headers: { Authorization: `Bearer ${pat}` } }, deadline);
  }

  private async post<T>(url: string, body: unknown, pat: string, deadline: number): Promise<T> {
    return this.request<T>(
      url,
      {
        method: 'POST',
        headers: { Authorization: `Bearer ${pat}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(body)
      },
      deadline
    );
  }

  private async request<T>(url: string, init: RequestInit, deadline: number): Promise<T> {
    const controller = new AbortController();
    const remaining = Math.max(0, deadline - Date.now());
    const timer = setTimeout(() => controller.abort(), remaining);
    try {
      let response: Response;
      try {
        response = await fetch(url, { ...init, signal: controller.signal });
      } catch (error) {
        if (error instanceof CollabUpstreamError) throw error;
        const isTimeout = error instanceof Error && error.name === 'AbortError';
        if (isTimeout) throw timeoutError('Coze 请求超时');
        throw networkError(`Coze 请求失败: ${error instanceof Error ? error.message : '未知错误'}`);
      }
      if (!response.ok) {
        const retryAfterSeconds = parseRetryAfterSeconds(response.headers?.get?.('retry-after'));
        throw upstreamFailedError(`Coze 返回 ${response.status}`, true, {
          upstreamStatus: response.status,
          ...(retryAfterSeconds !== undefined ? { retryAfterSeconds } : {})
        });
      }
      try {
        return (await response.json()) as T;
      } catch (error) {
        const message = error instanceof Error ? error.message : '未知错误';
        throw upstreamFailedError(`Coze 响应解析失败: ${message}`);
      }
    } finally {
      clearTimeout(timer);
    }
  }

  private sleep(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }
}

function readString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value : undefined;
}
