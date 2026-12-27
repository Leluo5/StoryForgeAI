// B1 真实模型接入 · OpenAI 兼容对话客户端
// 依据：B1 路线图「章节 / 剧情真实模型 Provider」；协议对齐知识库 KnowledgeOpenAiClient（/v1/chat/completions）。
// 职责：单次对话请求 + 超时中断 + 指数退避重试 + 上游错误分类。
// 设计：不感知 Nest 上下文与作者配置，凭据由调用方注入，便于单测替换 fetcher / sleep。

/** OpenAI 兼容凭据（baseUrl 可带或不带 /v1） */
export interface OpenAiChatCredentials {
  baseUrl: string;
  apiKey: string;
  model: string;
  /** 单次请求超时（毫秒），默认 120_000 */
  timeoutMs?: number;
  /** 可重试错误的额外重试次数，默认 2（不包含首次请求） */
  maxRetries?: number;
}

/** 上游错误分类（供 Provider 映射为 AiModelError / PlotModelError） */
export type OpenAiChatErrorCode =
  | 'NOT_CONFIGURED'
  | 'AUTH'
  | 'BAD_REQUEST'
  | 'RATE_LIMITED'
  | 'TIMEOUT'
  | 'UPSTREAM'
  | 'EMPTY_RESPONSE'
  | 'PARSE';

/** OpenAI 兼容调用错误：retryable 决定客户端是否退避重试 */
export class OpenAiChatError extends Error {
  readonly status: number | undefined;

  constructor(
    message: string,
    readonly code: OpenAiChatErrorCode,
    readonly retryable: boolean,
    status?: number
  ) {
    super(message);
    this.name = 'OpenAiChatError';
    this.status = status;
  }
}

export interface OpenAiChatInput {
  system: string;
  user: string;
  temperature?: number;
  maxTokens?: number;
  /**
   * 模型配置中心 P3：逐请求模型覆盖（凭据级凭据与超时不变）。
   * 未提供时沿用 `credentials.model`，关闭态行为与 P0 完全一致。
   */
  model?: string;
}

/**
 * 请求体字段白名单：OpenAI 兼容上游只接受下列字段。
 * 未支持的参数（含 undefined / 非有限数 / 非正 max_tokens）一律不入包，
 * 避免多传参数被上游判为 400（W28 参数接线口径：不支持的忽略而不是透传）。
 */
export interface ChatCompletionRequestBody {
  model: string;
  messages: Array<{ role: 'system' | 'user'; content: string }>;
  temperature: number;
  max_tokens?: number;
}

/** 未显式指定时沿用的默认温度（与 P0 行为一致） */
export const DEFAULT_CHAT_TEMPERATURE = 0.7;

/** 组装 chat/completions 请求体（纯函数，供单测直接断言最终请求体） */
export function buildChatCompletionBody(input: {
  model: string;
  system: string;
  user: string;
  temperature?: number;
  maxTokens?: number;
}): ChatCompletionRequestBody {
  const body: ChatCompletionRequestBody = {
    model: input.model,
    messages: [
      { role: 'system', content: input.system },
      { role: 'user', content: input.user }
    ],
    temperature:
      typeof input.temperature === 'number' && Number.isFinite(input.temperature)
        ? input.temperature
        : DEFAULT_CHAT_TEMPERATURE
  };
  // 仅在显式给出正数时写入 max_tokens；0 / NaN / 未提供都不写键
  if (typeof input.maxTokens === 'number' && Number.isFinite(input.maxTokens) && input.maxTokens > 0) {
    body.max_tokens = Math.floor(input.maxTokens);
  }
  return body;
}

/** 06 域批次 5（T5.1）：上游 usage 记账字段（只回传 token 数，不涉正文） */
export interface ChatUsage {
  prompt_tokens?: number;
  completion_tokens?: number;
}

interface ChatCompletionsResponse {
  choices?: Array<{ message?: { content?: string } }>;
  error?: { message?: string };
  usage?: ChatUsage;
}

/** 从响应体解析 usage（上游无 usage 字段时降级为 undefined，不阻断生成） */
export function parseChatUsage(payload?: { usage?: unknown }): ChatUsage | undefined {
  if (!payload || typeof payload !== 'object') return undefined;
  const usage = (payload as { usage?: unknown }).usage;
  if (!usage || typeof usage !== 'object') return undefined;
  const record = usage as Record<string, unknown>;
  const result: ChatUsage = {};
  if (typeof record.prompt_tokens === 'number' && Number.isFinite(record.prompt_tokens)) {
    result.prompt_tokens = record.prompt_tokens;
  }
  if (typeof record.completion_tokens === 'number' && Number.isFinite(record.completion_tokens)) {
    result.completion_tokens = record.completion_tokens;
  }
  return result.prompt_tokens !== undefined || result.completion_tokens !== undefined ? result : undefined;
}

const DEFAULT_TIMEOUT_MS = 120_000;
const DEFAULT_MAX_RETRIES = 2;
const MAX_BACKOFF_MS = 2_000;

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export class OpenAiCompatibleChatClient {
  private readonly baseUrl: string;
  private readonly timeoutMs: number;
  private readonly maxRetries: number;

  constructor(
    private readonly credentials: OpenAiChatCredentials,
    private readonly fetcher: typeof fetch = fetch,
    private readonly sleep: (ms: number) => Promise<void> = defaultSleep
  ) {
    if (!credentials.baseUrl || !credentials.apiKey || !credentials.model) {
      throw new OpenAiChatError('OpenAI 兼容凭据缺失（baseUrl/apiKey/model）', 'NOT_CONFIGURED', false);
    }
    this.baseUrl = credentials.baseUrl.replace(/\/+$/, '');
    this.timeoutMs = credentials.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.maxRetries = credentials.maxRetries ?? DEFAULT_MAX_RETRIES;
  }

  /** 允许传入带 /v1 或不带；统一补全，避免双前缀 */
  private endpoint(): string {
    return this.baseUrl.endsWith('/v1')
      ? `${this.baseUrl}/chat/completions`
      : `${this.baseUrl}/v1/chat/completions`;
  }

  /** 对话：system + user → 文本；可重试错误按指数退避重试，最终失败抛 OpenAiChatError */
  async chat(input: OpenAiChatInput): Promise<string> {
    const result = await this.chatWithUsage(input);
    return result.content;
  }

  /**
   * 06 域批次 5（T5.1）：对话 + 上游 usage 记账（不回传正文，只回传 token 数）。
   * 既有调用方继续用 chat() 保持语义不变；本方法供 processor 侧落账。
   */
  async chatWithUsage(input: OpenAiChatInput): Promise<{ content: string; usage?: ChatUsage }> {
    let lastError: unknown;
    for (let attempt = 0; attempt <= this.maxRetries; attempt += 1) {
      try {
        return await this.requestOnce(input);
      } catch (error) {
        lastError = error;
        const retryable = error instanceof OpenAiChatError && error.retryable;
        if (!retryable || attempt === this.maxRetries) throw error;
        await this.sleep(Math.min(MAX_BACKOFF_MS, 200 * 2 ** attempt));
      }
    }
    throw lastError instanceof Error
      ? lastError
      : new OpenAiChatError('OpenAI 兼容调用失败', 'UPSTREAM', true);
  }

  private async requestOnce(input: OpenAiChatInput): Promise<{ content: string; usage?: ChatUsage }> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      let response: Response;
      try {
        response = await this.fetcher(this.endpoint(), {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${this.credentials.apiKey}`
          },
          body: JSON.stringify(
            buildChatCompletionBody({
              // 模型配置中心 P3：逐请求覆盖优先，未传时沿用凭据默认模型
              model: input.model ?? this.credentials.model,
              system: input.system,
              user: input.user,
              ...(input.temperature !== undefined ? { temperature: input.temperature } : {}),
              ...(input.maxTokens !== undefined ? { maxTokens: input.maxTokens } : {})
            })
          ),
          signal: controller.signal
        });
      } catch (error) {
        // 超时走 AbortController.abort()，Node fetch 抛名为 AbortError 的异常
        if (error instanceof Error && error.name === 'AbortError') {
          throw new OpenAiChatError(`OpenAI 兼容请求超时（${this.timeoutMs}ms）`, 'TIMEOUT', true);
        }
        const message = error instanceof Error ? error.message : String(error);
        throw new OpenAiChatError(`OpenAI 兼容请求失败：${message}`, 'UPSTREAM', true);
      }

      if (!response.ok) {
        const body = await response.text().catch(() => '');
        throw this.statusError(response.status, body);
      }

      let payload: ChatCompletionsResponse;
      try {
        payload = (await response.json()) as ChatCompletionsResponse;
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        throw new OpenAiChatError(`OpenAI 兼容响应解析失败：${message}`, 'PARSE', true);
      }

      const content = payload.choices?.[0]?.message?.content;
      if (typeof content !== 'string' || !content.trim()) {
        throw new OpenAiChatError(
          `OpenAI 兼容对话无内容：${payload.error?.message ?? '空响应'}`,
          'EMPTY_RESPONSE',
          true
        );
      }
      const usage = parseChatUsage(payload);
      return { content, ...(usage ? { usage } : {}) };
    } finally {
      clearTimeout(timer);
    }
  }

  /** HTTP 状态 → 错误分类：4xx 鉴权/参数错误不重试，429/5xx/超时可重试 */
  private statusError(status: number, body: string): OpenAiChatError {
    const message = `OpenAI 兼容上游 ${status}：${body.slice(0, 300)}`;
    if (status === 401 || status === 403) return new OpenAiChatError(message, 'AUTH', false, status);
    if (status === 429) return new OpenAiChatError(message, 'RATE_LIMITED', true, status);
    if (status === 408 || status === 425) return new OpenAiChatError(message, 'TIMEOUT', true, status);
    if (status >= 500) return new OpenAiChatError(message, 'UPSTREAM', true, status);
    return new OpenAiChatError(message, 'BAD_REQUEST', false, status);
  }
}

/** env 形状（只声明本客户端需要的键，便于测试注入） */
export interface OpenAiEnvSource {
  AI_OPENAI_BASE_URL?: string | undefined;
  AI_OPENAI_API_KEY?: string | undefined;
  AI_OPENAI_MODEL?: string | undefined;
  AI_OPENAI_TIMEOUT_MS?: number | undefined;
  AI_OPENAI_MAX_RETRIES?: number | undefined;
}

/**
 * 从 env 形状解析凭据；baseUrl / apiKey / model 任一缺失返回 undefined（调用方回退 Mock）。
 * @param modelOverride 剧情模型等场景可覆盖 model（如 PLOT_OPENAI_MODEL）
 */
export function resolveOpenAiChatCredentials(
  source: OpenAiEnvSource,
  modelOverride?: string
): OpenAiChatCredentials | undefined {
  const model = modelOverride ?? source.AI_OPENAI_MODEL;
  if (!source.AI_OPENAI_BASE_URL || !source.AI_OPENAI_API_KEY || !model) return undefined;
  return {
    baseUrl: source.AI_OPENAI_BASE_URL,
    apiKey: source.AI_OPENAI_API_KEY,
    model,
    ...(source.AI_OPENAI_TIMEOUT_MS ? { timeoutMs: source.AI_OPENAI_TIMEOUT_MS } : {}),
    ...(source.AI_OPENAI_MAX_RETRIES !== undefined ? { maxRetries: source.AI_OPENAI_MAX_RETRIES } : {})
  };
}
