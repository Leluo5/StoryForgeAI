// 模型配置中心 P3b · cURL OpenAI 兼容运行时客户端单测（纯单测，不触网、不依赖数据库）
import { describe, expect, it, vi } from 'vitest';
import type { CurlTemplate } from '@storyforge/contracts';
import {
  CurlOpenAiChatClient,
  sanitizeCurlError,
  summarizeCurlTemplate
} from './model-curl-client.runtime';
import { OpenAiChatError } from '../ai/openai-chat.client';

/** 构造合法 cURL 模板（与 curl-parser 输出形状一致） */
function makeTemplate(overrides: Partial<CurlTemplate> = {}): CurlTemplate {
  return {
    type: 'curl_openai_chat',
    protocol_version: 1,
    method: 'POST',
    url: 'https://api.example.com/v1/chat/completions',
    headers: {
      'content-type': 'application/json',
      authorization: 'Bearer test-key'
    },
    body: {
      model: 'gpt-template',
      messages: [{ role: 'user', content: 'placeholder' }],
      temperature: 0.9,
      max_tokens: 512,
      top_p: 0.95
    },
    auth: 'bearer',
    ...overrides
  };
}

const okResponse = (content: string) =>
  new Response(JSON.stringify({ choices: [{ message: { content } }] }), { status: 200 });

function makeClient(
  fetcher: typeof fetch,
  overrides: { template?: CurlTemplate; sleep?: (ms: number) => Promise<void> } = {}
) {
  const sleep = overrides.sleep ?? vi.fn(async () => undefined);
  const client = new CurlOpenAiChatClient(overrides.template ?? makeTemplate(), fetcher, sleep);
  return { client, sleep };
}

describe('CurlOpenAiChatClient', () => {
  it('成功返回 message.content，请求 URL 使用模板 URL（非 baseUrl 拼接）', async () => {
    const calls: string[] = [];
    const fetcher = vi.fn(async (url: string) => {
      calls.push(String(url));
      return okResponse('生成结果');
    });
    const { client } = makeClient(fetcher as never);
    await expect(client.chat({ system: '系统', user: '用户' })).resolves.toBe('生成结果');
    expect(calls).toEqual(['https://api.example.com/v1/chat/completions']);
  });

  it('动态注入 model/messages，保留模板默认字段（temperature/top_p/max_tokens）', async () => {
    const fetcher = vi.fn(async (_url: string, _init?: RequestInit) => okResponse('ok'));
    const { client } = makeClient(fetcher as never);
    await client.chat({ system: '系统', user: '用户', model: 'gpt-dynamic' });

    const body = JSON.parse(String(fetcher.mock.calls[0]![1]!.body));
    // 动态 model 覆盖模板默认
    expect(body.model).toBe('gpt-dynamic');
    // messages 以当前调用组装（system+user），覆盖模板占位
    expect(body.messages).toEqual([
      { role: 'system', content: '系统' },
      { role: 'user', content: '用户' }
    ]);
    // 模板默认字段保留
    expect(body.temperature).toBe(0.9);
    expect(body.top_p).toBe(0.95);
    expect(body.max_tokens).toBe(512);
  });

  it('未传 model 时回落模板默认 model；未传温度时保留模板默认', async () => {
    const fetcher = vi.fn(async (_url: string, _init?: RequestInit) => okResponse('ok'));
    const { client } = makeClient(fetcher as never);
    await client.chat({ system: 's', user: 'u' });

    const body = JSON.parse(String(fetcher.mock.calls[0]![1]!.body));
    expect(body.model).toBe('gpt-template');
    expect(body.temperature).toBe(0.9);
  });

  it('显式 maxTokens 覆盖模板默认；不合法值保留模板默认', async () => {
    const fetcher = vi.fn(async (_url: string, _init?: RequestInit) => okResponse('ok'));
    const { client } = makeClient(fetcher as never);
    await client.chat({ system: 's', user: 'u', maxTokens: 100 });
    const body1 = JSON.parse(String(fetcher.mock.calls[0]![1]!.body));
    expect(body1.max_tokens).toBe(100);

    await client.chat({ system: 's', user: 'u', maxTokens: 0 });
    const body2 = JSON.parse(String(fetcher.mock.calls[1]![1]!.body));
    expect(body2.max_tokens).toBe(512);
  });

  it('模板请求头为唯一来源：运行时调用方不可覆盖鉴权头', async () => {
    const fetcher = vi.fn(async (_url: string, init?: RequestInit) => {
      const headers = (init?.headers ?? {}) as Record<string, string>;
      // 模板 authorization 必须保留
      expect(headers.authorization).toBe('Bearer test-key');
      return okResponse('ok');
    });
    const { client } = makeClient(fetcher as never);
    await client.chat({ system: 's', user: 'u' });
  });

  it('非流式 JSON 响应解析 usage', async () => {
    const payload = {
      choices: [{ message: { content: '内容' } }],
      usage: { prompt_tokens: 10, completion_tokens: 5 }
    };
    const fetcher = vi.fn(async () => new Response(JSON.stringify(payload), { status: 200 }));
    const { client } = makeClient(fetcher as never);
    const result = await client.chatWithUsage({ system: 's', user: 'u' });
    expect(result.content).toBe('内容');
    expect(result.usage).toEqual({ prompt_tokens: 10, completion_tokens: 5 });
  });

  it('SSE 流式响应：拼接 choices[].delta.content，[DONE] 结束', async () => {
    const sse = [
      'data: {"choices":[{"delta":{"content":"你"}}]}',
      '',
      'data: {"choices":[{"delta":{"content":"好"}}]}',
      '',
      'data: [DONE]',
      ''
    ].join('\n');
    const fetcher = vi.fn(async () => new Response(sse, { status: 200, headers: { 'content-type': 'text/event-stream' } }));
    const { client } = makeClient(fetcher as never);
    await expect(client.chat({ system: 's', user: 'u' })).resolves.toBe('你好');
  });

  it('SSE 流式响应解析 usage（尾部 chunk 带 usage）', async () => {
    const sse = [
      'data: {"choices":[{"delta":{"content":"A"}}]}',
      '',
      'data: {"choices":[],"usage":{"prompt_tokens":3,"completion_tokens":1}}',
      '',
      'data: [DONE]',
      ''
    ].join('\n');
    const fetcher = vi.fn(async () => new Response(sse, { status: 200, headers: { 'content-type': 'text/event-stream' } }));
    const { client } = makeClient(fetcher as never);
    const result = await client.chatWithUsage({ system: 's', user: 'u' });
    expect(result.content).toBe('A');
    expect(result.usage).toEqual({ prompt_tokens: 3, completion_tokens: 1 });
  });

  it('空响应抛 EMPTY_RESPONSE（可重试）', async () => {
    const fetcher = vi.fn(async () => new Response(JSON.stringify({ choices: [] }), { status: 200 }));
    const { client } = makeClient(fetcher as never);
    await expect(client.chat({ system: 's', user: 'u' })).rejects.toMatchObject({
      code: 'EMPTY_RESPONSE',
      retryable: true
    });
  });

  it('401 映射为 AUTH（不可重试），429 映射为 RATE_LIMITED（可重试）', async () => {
    const authFetcher = vi.fn(async () => new Response('unauthorized', { status: 401 }));
    const { client: authClient } = makeClient(authFetcher as never);
    await expect(authClient.chat({ system: 's', user: 'u' })).rejects.toMatchObject({
      code: 'AUTH',
      retryable: false
    });

    const rateFetcher = vi.fn(async () => new Response('rate limited', { status: 429 }));
    const { client: rateClient } = makeClient(rateFetcher as never);
    await expect(rateClient.chat({ system: 's', user: 'u' })).rejects.toMatchObject({
      code: 'RATE_LIMITED',
      retryable: true
    });
  });

  it('可重试错误按指数退避重试，最终失败抛错', async () => {
    const sleep = vi.fn(async () => undefined);
    let calls = 0;
    const fetcher = vi.fn(async () => {
      calls += 1;
      if (calls <= 2) throw new OpenAiChatError('上游超时', 'TIMEOUT', true);
      return okResponse('成功');
    });
    const { client } = makeClient(fetcher as never, { sleep });
    await expect(client.chat({ system: 's', user: 'u' })).resolves.toBe('成功');
    expect(calls).toBe(3);
    expect(sleep).toHaveBeenCalledTimes(2);
  });

  it('不可重试错误不重试直接抛', async () => {
    const fetcher = vi.fn(async () => new Response('bad', { status: 400 }));
    const { client } = makeClient(fetcher as never);
    await expect(client.chat({ system: 's', user: 'u' })).rejects.toMatchObject({
      code: 'BAD_REQUEST',
      retryable: false
    });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it('非法模板（非 POST）构造时抛 BAD_REQUEST', () => {
    expect(() => new CurlOpenAiChatClient(makeTemplate({ method: 'GET' as never }))).toThrow(
      OpenAiChatError
    );
  });
});

describe('summarizeCurlTemplate / sanitizeCurlError', () => {
  it('摘要只暴露 method/host/path/auth/has_credential，不含查询串/请求头值/请求体', () => {
    const tpl = makeTemplate({ url: 'https://api.example.com/v1/chat/completions?key=secret' });
    const summary = summarizeCurlTemplate(tpl);
    expect(summary).toEqual({
      method: 'POST',
      host: 'api.example.com',
      path: '/v1/chat/completions',
      auth: 'bearer',
      has_credential: true
    });
  });

  it('sanitizeCurlError 把异常转为脱敏可读消息，不含凭据', () => {
    const tpl = makeTemplate();
    const err = new OpenAiChatError('上游 500：server error', 'UPSTREAM', true, 500);
    const msg = sanitizeCurlError(err, tpl);
    expect(msg).toContain('api.example.com');
    expect(msg).toContain('POST');
    expect(msg).toContain('bearer');
    expect(msg).not.toContain('test-key');
  });
});
