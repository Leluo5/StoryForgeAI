// B1 · OpenAI 兼容对话客户端：超时 / 重试 / 错误映射（纯单测，不触网、不依赖数据库）
import { describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_CHAT_TEMPERATURE,
  OpenAiChatError,
  OpenAiCompatibleChatClient,
  buildChatCompletionBody,
  parseChatUsage,
  resolveOpenAiChatCredentials
} from './openai-chat.client';

const okResponse = (content: string) =>
  new Response(JSON.stringify({ choices: [{ message: { content } }] }), { status: 200 });

function makeClient(
  fetcher: typeof fetch,
  overrides: { baseUrl?: string; timeoutMs?: number; maxRetries?: number; sleep?: (ms: number) => Promise<void> } = {}
) {
  const sleep = overrides.sleep ?? vi.fn(async () => undefined);
  const client = new OpenAiCompatibleChatClient(
    {
      baseUrl: overrides.baseUrl ?? 'https://gw.example.com',
      apiKey: 'test-key',
      model: 'gpt-test',
      ...(overrides.timeoutMs !== undefined ? { timeoutMs: overrides.timeoutMs } : {}),
      ...(overrides.maxRetries !== undefined ? { maxRetries: overrides.maxRetries } : {})
    },
    fetcher,
    sleep
  );
  return { client, sleep };
}

describe('OpenAiCompatibleChatClient', () => {
  it('凭据缺失抛 NOT_CONFIGURED（不可重试）', () => {
    expect(() => new OpenAiCompatibleChatClient({ baseUrl: '', apiKey: '', model: '' })).toThrow(
      OpenAiChatError
    );
    try {
      new OpenAiCompatibleChatClient({ baseUrl: '', apiKey: '', model: '' });
    } catch (error) {
      expect((error as OpenAiChatError).code).toBe('NOT_CONFIGURED');
      expect((error as OpenAiChatError).retryable).toBe(false);
    }
  });

  it('endpoint 自动补全 /v1，且不产生双前缀', async () => {
    const calls: string[] = [];
    const fetcher = vi.fn(async (url: string) => {
      calls.push(String(url));
      return okResponse('ok');
    });
    const { client } = makeClient(fetcher as never);
    await client.chat({ system: 's', user: 'u' });

    const withV1 = makeClient(fetcher as never, { baseUrl: 'https://gw.example.com/v1/' });
    await withV1.client.chat({ system: 's', user: 'u' });

    expect(calls).toEqual([
      'https://gw.example.com/v1/chat/completions',
      'https://gw.example.com/v1/chat/completions'
    ]);
  });

  it('成功返回 message.content，并按 model/messages/temperature 组包', async () => {
    const fetcher = vi.fn(async (_url: string, _init?: RequestInit) => okResponse('生成结果'));
    const { client } = makeClient(fetcher as never);
    await expect(client.chat({ system: '系统', user: '用户' })).resolves.toBe('生成结果');

    const body = JSON.parse(String(fetcher.mock.calls[0]![1]!.body));
    expect(body.model).toBe('gpt-test');
    expect(body.messages).toEqual([
      { role: 'system', content: '系统' },
      { role: 'user', content: '用户' }
    ]);
    expect(body.temperature).toBe(0.7);
  });

  it('默认请求体字段白名单：未显式给参数时不写 max_tokens，默认温度 0.7', async () => {
    const fetcher = vi.fn(async (_url: string, _init?: RequestInit) => okResponse('ok'));
    const { client } = makeClient(fetcher as never);
    await client.chat({ system: '系统', user: '用户' });

    const body = JSON.parse(String(fetcher.mock.calls[0]![1]!.body));
    expect(Object.keys(body).sort()).toEqual(['messages', 'model', 'temperature']);
    expect(body.temperature).toBe(DEFAULT_CHAT_TEMPERATURE);
    expect('max_tokens' in body).toBe(false);
  });

  it('显式温度与 max_tokens 按 OpenAI 兼容字段名入包', async () => {
    const fetcher = vi.fn(async (_url: string, _init?: RequestInit) => okResponse('ok'));
    const { client } = makeClient(fetcher as never);
    await client.chat({ system: '系统', user: '用户', temperature: 0.3, maxTokens: 2048.7 });

    const body = JSON.parse(String(fetcher.mock.calls[0]![1]!.body));
    expect(body.temperature).toBe(0.3);
    expect(body.max_tokens).toBe(2048);
  });

  it('逐请求 model 覆盖优先于凭据默认模型，未传时沿用 credentials.model（模型配置中心 P3）', async () => {
    const fetcher = vi.fn(async (_url: string, _init?: RequestInit) => okResponse('ok'));
    const { client } = makeClient(fetcher as never);

    await client.chat({ system: 's', user: 'u', model: 'glm-4-plus' });
    const overridden = JSON.parse(String(fetcher.mock.calls[0]![1]!.body));
    expect(overridden.model).toBe('glm-4-plus');

    await client.chat({ system: 's', user: 'u' });
    const fallback = JSON.parse(String(fetcher.mock.calls[1]![1]!.body));
    expect(fallback.model).toBe('gpt-test');
  });

  it('chatWithUsage 同样支持逐请求 model 覆盖（P3 记账路径）', async () => {
    const fetcher = vi.fn(async (_url: string, _init?: RequestInit) => okResponse('ok'));
    const { client } = makeClient(fetcher as never);
    await client.chatWithUsage({ system: 's', user: 'u', model: 'deepseek-v4' });

    const body = JSON.parse(String(fetcher.mock.calls[0]![1]!.body));
    expect(body.model).toBe('deepseek-v4');
  });

  it('上游不支持的取值被忽略：非正 / 非有限 max_tokens 与未知字段都不入包（不会 400）', () => {
    for (const maxTokens of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
      const body = buildChatCompletionBody({ model: 'm', system: 's', user: 'u', maxTokens });
      expect('max_tokens' in body).toBe(false);
    }
    // provider 不支持的字段（如 top_p / seed）不得透传：白名单外的键一律丢弃
    const body = buildChatCompletionBody({
      model: 'm',
      system: 's',
      user: 'u',
      top_p: 0.9,
      seed: 42
    } as never);
    expect(Object.keys(body).sort()).toEqual(['messages', 'model', 'temperature']);
  });

  it('401 鉴权失败不重试，只调用一次', async () => {
    const fetcher = vi.fn(async () => new Response('unauthorized', { status: 401 }));
    const { client, sleep } = makeClient(fetcher as never, { maxRetries: 2 });

    await expect(client.chat({ system: 's', user: 'u' })).rejects.toMatchObject({
      code: 'AUTH',
      retryable: false
    });
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(sleep).not.toHaveBeenCalled();
  });

  it('429 / 5xx 可重试：退避后成功', async () => {
    const responses = [
      new Response('rate limited', { status: 429 }),
      new Response('bad gateway', { status: 502 }),
      okResponse('重试成功')
    ];
    const fetcher = vi.fn(async () => responses.shift()!);
    const { client, sleep } = makeClient(fetcher as never, { maxRetries: 2 });

    await expect(client.chat({ system: 's', user: 'u' })).resolves.toBe('重试成功');
    expect(fetcher).toHaveBeenCalledTimes(3);
    expect(sleep).toHaveBeenNthCalledWith(1, 200);
    expect(sleep).toHaveBeenNthCalledWith(2, 400);
  });

  it('重试次数耗尽后抛最后一个错误', async () => {
    const fetcher = vi.fn(async () => new Response('down', { status: 503 }));
    const { client } = makeClient(fetcher as never, { maxRetries: 1 });

    await expect(client.chat({ system: 's', user: 'u' })).rejects.toMatchObject({
      code: 'UPSTREAM',
      retryable: true
    });
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it('请求超时映射为 TIMEOUT（可重试）', async () => {
    const fetcher = vi.fn(
      (_url: string, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            reject(Object.assign(new Error('aborted'), { name: 'AbortError' }));
          });
        })
    );
    const { client } = makeClient(fetcher as never, { timeoutMs: 20, maxRetries: 0 });

    await expect(client.chat({ system: 's', user: 'u' })).rejects.toMatchObject({
      code: 'TIMEOUT',
      retryable: true
    });
  });

  it('空内容映射为 EMPTY_RESPONSE，可重试', async () => {
    const fetcher = vi.fn(async () => okResponse('   '));
    const { client } = makeClient(fetcher as never, { maxRetries: 0 });

    await expect(client.chat({ system: 's', user: 'u' })).rejects.toMatchObject({
      code: 'EMPTY_RESPONSE',
      retryable: true
    });
  });

  it('422 参数错误映射为 BAD_REQUEST，不重试', async () => {
    const fetcher = vi.fn(async () => new Response('bad request', { status: 422 }));
    const { client } = makeClient(fetcher as never, { maxRetries: 2 });

    await expect(client.chat({ system: 's', user: 'u' })).rejects.toMatchObject({
      code: 'BAD_REQUEST',
      retryable: false
    });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it('网络异常映射为 UPSTREAM（可重试）', async () => {
    const fetcher = vi.fn(async () => {
      throw new Error('ECONNRESET');
    });
    const { client } = makeClient(fetcher as never, { maxRetries: 1 });

    await expect(client.chat({ system: 's', user: 'u' })).rejects.toMatchObject({
      code: 'UPSTREAM',
      retryable: true
    });
    expect(fetcher).toHaveBeenCalledTimes(2);
  });
});

describe('resolveOpenAiChatCredentials', () => {
  it('凭据齐全时返回配置，maxRetries=0 也保留', () => {
    expect(
      resolveOpenAiChatCredentials({
        AI_OPENAI_BASE_URL: 'https://api.example.com/v1',
        AI_OPENAI_API_KEY: 'k',
        AI_OPENAI_MODEL: 'm',
        AI_OPENAI_TIMEOUT_MS: 30_000,
        AI_OPENAI_MAX_RETRIES: 0
      })
    ).toEqual({
      baseUrl: 'https://api.example.com/v1',
      apiKey: 'k',
      model: 'm',
      timeoutMs: 30_000,
      maxRetries: 0
    });
  });

  it('模型覆盖优先，任一必填项缺失返回 undefined', () => {
    const base = {
      AI_OPENAI_BASE_URL: 'https://api.example.com/v1',
      AI_OPENAI_API_KEY: 'k',
      AI_OPENAI_MODEL: 'default-model'
    };
    expect(resolveOpenAiChatCredentials(base, 'plot-model')?.model).toBe('plot-model');
    expect(resolveOpenAiChatCredentials({ ...base, AI_OPENAI_API_KEY: '' })).toBeUndefined();
    expect(resolveOpenAiChatCredentials({ ...base, AI_OPENAI_MODEL: undefined }, undefined)).toBeUndefined();
  });
});

describe('parseChatUsage（06 域批次 5 T5.1）', () => {
  it('上游带 usage 时解析 prompt/completion tokens', () => {
    expect(parseChatUsage({ usage: { prompt_tokens: 100, completion_tokens: 50 } }))
      .toEqual({ prompt_tokens: 100, completion_tokens: 50 });
  });
  it('usage 缺失或非对象 → undefined（降级不阻断生成）', () => {
    expect(parseChatUsage({})).toBeUndefined();
    expect(parseChatUsage({ usage: null })).toBeUndefined();
    expect(parseChatUsage(undefined)).toBeUndefined();
  });
  it('只出现部分 token 字段时按存在解析', () => {
    expect(parseChatUsage({ usage: { prompt_tokens: 10 } })).toEqual({ prompt_tokens: 10 });
    expect(parseChatUsage({ usage: { completion_tokens: 20 } })).toEqual({ completion_tokens: 20 });
  });
  it('非有限数值字段忽略', () => {
    expect(parseChatUsage({ usage: { prompt_tokens: 'x', completion_tokens: 5 } })).toEqual({ completion_tokens: 5 });
  });
  it('chat() 保持返回 string，chatWithUsage() 返回 content + usage', async () => {
    const fetcher = vi.fn(async () => new Response(
      JSON.stringify({ choices: [{ message: { content: '正文' } }], usage: { prompt_tokens: 7, completion_tokens: 3 } }),
      { status: 200 }
    ));
    const { client } = makeClient(fetcher as never, { maxRetries: 0 });
    await expect(client.chat({ system: 's', user: 'u' })).resolves.toBe('正文');
    await expect(client.chatWithUsage({ system: 's', user: 'u' })).resolves.toEqual({
      content: '正文',
      usage: { prompt_tokens: 7, completion_tokens: 3 }
    });
  });
  it('无 usage 时 chatWithUsage() 不带 usage 键（exactOptionalPropertyTypes）', async () => {
    const fetcher = vi.fn(async () => okResponse('正文'));
    const { client } = makeClient(fetcher as never, { maxRetries: 0 });
    const result = await client.chatWithUsage({ system: 's', user: 'u' });
    expect(result.content).toBe('正文');
    expect('usage' in result).toBe(false);
  });
});
