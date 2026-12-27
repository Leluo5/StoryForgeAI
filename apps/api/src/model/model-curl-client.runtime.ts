// 模型配置中心 P3b · cURL OpenAI 兼容运行时客户端
// 职责：把已加密保存的 cURL 模板（CurlTemplate）作为真实请求模板执行——解密→规范化→
// 注入动态 model/messages/temperature/max_tokens→发送→解析 JSON/SSE 响应→错误脱敏。
// 设计：纯运行时、不感知 Nest 上下文与作者配置，模板由调用方（ModelConnectionService.getConnectionTemplate）
// 解密后注入，便于单测替换 fetcher / sleep。凭据与请求头完全来自模板，调用方不可覆盖。
// 安全：模板明文只在请求期间存在，调用结束立即丢弃；异常/日志只带脱敏摘要，绝不记录
// 完整模板、鉴权头值、API Key 或请求体内容。
import type { CurlTemplate, CurlAuthKind } from '@storyforge/contracts';
import {
  OpenAiChatError,
  parseChatUsage,
  type ChatUsage,
  type OpenAiChatErrorCode
} from '../ai/openai-chat.client';

/** 单次请求超时（毫秒） */
const DEFAULT_TIMEOUT_MS = 120_000;
/** 可重试错误的额外重试次数（不含首次） */
const DEFAULT_MAX_RETRIES = 2;
/** 指数退避上限 */
const MAX_BACKOFF_MS = 2_000;

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** 动态注入的调用参数（与 OpenAiChatInput 对齐；model 未传时回落模板默认 model） */
export interface CurlChatInput {
  system: string;
  user: string;
  temperature?: number;
  maxTokens?: number;
  model?: string;
}

/**
 * cURL OpenAI 兼容运行时客户端。
 *
 * 模板约束（已在解析阶段校验）：
 * - method === 'POST'，url 路径以 /chat/completions 结尾；
 * - headers 含鉴权头（Authorization / x-api-key 等），运行时不可被调用方覆盖；
 * - body 为默认 JSON 请求体，含字符串 model 与数组 messages；运行时以当前调用覆盖对应字段。
 */
export class CurlOpenAiChatClient {
  private readonly timeoutMs: number;
  private readonly maxRetries: number;

  constructor(
    private readonly template: CurlTemplate,
    private readonly fetcher: typeof fetch = fetch,
    private readonly sleep: (ms: number) => Promise<void> = defaultSleep
  ) {
    if (template.type !== 'curl_openai_chat' || template.method !== 'POST') {
      throw new OpenAiChatError('cURL 模板协议不受支持', 'BAD_REQUEST', false);
    }
    this.timeoutMs = DEFAULT_TIMEOUT_MS;
    this.maxRetries = DEFAULT_MAX_RETRIES;
  }

  /** 对话：system + user → 文本；可重试错误按指数退避重试，最终失败抛 OpenAiChatError */
  async chat(input: CurlChatInput): Promise<string> {
    const result = await this.chatWithUsage(input);
    return result.content;
  }

  /** 对话 + 上游 usage 记账（不回传正文，只回传 token 数） */
  async chatWithUsage(input: CurlChatInput): Promise<{ content: string; usage?: ChatUsage }> {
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
      : new OpenAiChatError('cURL 模型调用失败', 'UPSTREAM', true);
  }

  /**
   * 构造最终请求体（纯函数，供单测断言）。
   * 以模板默认 body 为基底，覆盖 model/messages（system+user 组 messages）/temperature/max_tokens。
   * 保留模板中其余默认字段（如 top_p / stop / max_tokens 模板默认），仅覆盖当前调用显式给的键。
   */
  buildRequestBody(input: CurlChatInput): Record<string, unknown> {
    const body: Record<string, unknown> = { ...this.template.body };
    // 动态 model 优先，未传回落模板默认 model（解析阶段已保证字符串）
    body.model = input.model ?? body.model;
    // messages：以当前调用的 system+user 组装；模板默认 messages 仅作为形状校验占位，运行时覆盖
    body.messages = [
      { role: 'system', content: input.system },
      { role: 'user', content: input.user }
    ];
    // 仅显式给出合法值时覆盖模板默认；否则保留模板默认字段
    if (typeof input.temperature === 'number' && Number.isFinite(input.temperature)) {
      body.temperature = input.temperature;
    }
    if (
      typeof input.maxTokens === 'number' &&
      Number.isFinite(input.maxTokens) &&
      input.maxTokens > 0
    ) {
      body.max_tokens = Math.floor(input.maxTokens);
    }
    return body;
  }

  private async requestOnce(input: CurlChatInput): Promise<{ content: string; usage?: ChatUsage }> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      let response: Response;
      try {
        response = await this.fetcher(this.template.url, {
          method: 'POST',
          headers: this.buildHeaders(),
          body: JSON.stringify(this.buildRequestBody(input)),
          signal: controller.signal
        });
      } catch (error) {
        if (error instanceof Error && error.name === 'AbortError') {
          throw new OpenAiChatError(`cURL 模型请求超时（${this.timeoutMs}ms）`, 'TIMEOUT', true);
        }
        const message = error instanceof Error ? error.message : String(error);
        throw new OpenAiChatError(`cURL 模型请求失败：${message}`, 'UPSTREAM', true);
      }

      if (!response.ok) {
        const body = await response.text().catch(() => '');
        throw this.statusError(response.status, body);
      }

      const contentType = response.headers.get('content-type') ?? '';
      const text = await response.text().catch(() => '');

      if (contentType.includes('text/event-stream')) {
        return this.parseSse(text, input);
      }

      return this.parseJson(text);
    } finally {
      clearTimeout(timer);
    }
  }

  /** 组装请求头：模板请求头为唯一来源，运行时不可覆盖（鉴权头固定来自模板） */
  private buildHeaders(): Record<string, string> {
    const headers: Record<string, string> = { ...this.template.headers };
    // 模板未显式给 Content-Type 时补默认 JSON
    if (!hasHeader(headers, 'content-type')) {
      headers['content-type'] = 'application/json';
    }
    return headers;
  }

  /** 非流式：读取 choices[0].message.content */
  private parseJson(text: string): { content: string; usage?: ChatUsage } {
    let payload: {
      choices?: Array<{ message?: { content?: unknown } }>;
      error?: { message?: string };
      usage?: unknown;
    };
    try {
      payload = JSON.parse(text) as typeof payload;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      throw new OpenAiChatError(`cURL 模型响应解析失败：${message}`, 'PARSE', true);
    }
    const content = payload.choices?.[0]?.message?.content;
    if (typeof content !== 'string' || !content.trim()) {
      throw new OpenAiChatError(
        `cURL 模型对话无内容：${payload.error?.message ?? '空响应'}`,
        'EMPTY_RESPONSE',
        true
      );
    }
    const usage = parseChatUsage(payload);
    return { content, ...(usage ? { usage } : {}) };
  }

  /**
   * SSE 流式：按事件行解析，data: [DONE] 结束，拼接 choices[].delta.content。
   * 首期按现有 AI 任务非流式能力接入；流式解析作为兜底，拼接后返回完整文本。
   */
  private parseSse(text: string, input: CurlChatInput): { content: string; usage?: ChatUsage } {
    const lines = text.split('\n');
    const chunks: string[] = [];
    let usage: ChatUsage | undefined;
    for (const rawLine of lines) {
      const line = rawLine.trim();
      if (!line.startsWith('data:')) continue;
      const data = line.slice(5).trim();
      if (data === '[DONE]') break;
      if (!data) continue;
      let chunk: { choices?: Array<{ delta?: { content?: unknown } }>; usage?: unknown };
      try {
        chunk = JSON.parse(data) as typeof chunk;
      } catch {
        // 无法解析的事件行跳过（容错），不把原始响应写入日志
        continue;
      }
      const delta = chunk.choices?.[0]?.delta?.content;
      if (typeof delta === 'string' && delta.length > 0) {
        chunks.push(delta);
      }
      const u = parseChatUsage(chunk);
      if (u) usage = u;
    }
    const content = chunks.join('');
    if (!content.trim()) {
      throw new OpenAiChatError(`cURL 模型流式对话无内容：${input.model ?? this.template.body.model ?? ''}`, 'EMPTY_RESPONSE', true);
    }
    return { content, ...(usage ? { usage } : {}) };
  }

  /** HTTP 状态 → 错误分类：4xx 鉴权/参数错误不重试，429/5xx/超时可重试；错误消息只带状态与截断体 */
  private statusError(status: number, body: string): OpenAiChatError {
    // 错误消息脱敏：只保留 HTTP 状态与截断后的响应体（响应体可能含错误描述，不含请求凭据）
    const message = `cURL 模型上游 ${status}：${body.slice(0, 300)}`;
    if (status === 401 || status === 403) return new OpenAiChatError(message, 'AUTH', false, status);
    if (status === 429) return new OpenAiChatError(message, 'RATE_LIMITED', true, status);
    if (status === 408 || status === 425) return new OpenAiChatError(message, 'TIMEOUT', true, status);
    if (status >= 500) return new OpenAiChatError(message, 'UPSTREAM', true, status);
    return new OpenAiChatError(message, 'BAD_REQUEST', false, status);
  }
}

/** 请求头名大小写不敏感查找 */
function hasHeader(headers: Record<string, string>, name: string): boolean {
  const lower = name.toLowerCase();
  return Object.keys(headers).some((k) => k.toLowerCase() === lower);
}

/** 错误脱敏摘要：只暴露模板的 method/host/path/鉴权方式/是否有凭据，不含 URL 查询、请求头值、请求体 */
export function summarizeCurlTemplate(template: CurlTemplate): {
  method: string;
  host: string;
  path: string;
  auth: CurlAuthKind;
  has_credential: boolean;
} {
  const parsedUrl = new URL(template.url);
  return {
    method: template.method,
    host: parsedUrl.host,
    path: parsedUrl.pathname,
    auth: template.auth,
    has_credential: template.auth !== 'none'
  };
}

/** 错误消息脱敏：OpenAiChatError 消息已由 statusError 截断；此函数把任意异常转为可记录的安全消息 */
export function sanitizeCurlError(error: unknown, template: CurlTemplate): string {
  const summary = summarizeCurlTemplate(template);
  if (error instanceof OpenAiChatError) {
    return `[cURL:${summary.method} ${summary.host}${summary.path} auth=${summary.auth}] ${error.message}`;
  }
  const message = error instanceof Error ? error.message : String(error);
  return `[cURL:${summary.method} ${summary.host}${summary.path} auth=${summary.auth}] ${message}`;
}
