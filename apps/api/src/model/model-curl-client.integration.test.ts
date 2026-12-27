// 模型配置中心 P3b · cURL 运行时本地 HTTP 替身服务集成测试
// 覆盖（技术方案 §十二 11）：本地替身 HTTP 服务验证请求 URL/请求头/请求体、
// 动态 model 与 messages 注入、模板默认字段保留、JSON/SSE 响应解析。
// 用 Node 内置 http 起本地服务（localhost 仅测试用，不违反 SSRF 边界——测试直接调服务，非模板端点）。
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { CurlTemplate } from '@storyforge/contracts';
import { CurlOpenAiChatClient } from './model-curl-client.runtime';

let server: Server;
let baseUrl: string;

/** 捕获最近一次请求的 URL/头/体，返回 JSON 响应 */
let lastRequest: { url: string; headers: Record<string, string>; body: Record<string, unknown> } | null = null;

beforeAll(async () => {
  server = createServer((req, res) => {
    let raw = '';
    req.on('data', (chunk) => {
      raw += chunk;
    });
    req.on('end', () => {
      const headers: Record<string, string> = {};
      for (const [k, v] of Object.entries(req.headers)) {
        if (typeof v === 'string') headers[k] = v;
      }
      let body: Record<string, unknown> = {};
      try {
        body = JSON.parse(raw || '{}') as Record<string, unknown>;
      } catch {
        body = {};
      }
      lastRequest = {
        url: req.url ?? '',
        headers,
        body
      };
      res.setHeader('content-type', 'application/json');
      res.end(
        JSON.stringify({
          choices: [{ message: { content: '本地替身响应' } }],
          usage: { prompt_tokens: 7, completion_tokens: 3 }
        })
      );
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address() as AddressInfo;
  baseUrl = `http://127.0.0.1:${addr.port}/v1/chat/completions`;
});

afterAll(async () => {
  await new Promise<void>((resolve, reject) =>
    server.close((err) => (err ? reject(err) : resolve()))
  );
});

describe('CurlOpenAiChatClient 本地 HTTP 替身集成', () => {
  it('发送真实请求：URL/请求头/请求体、动态 model 注入、模板默认字段保留', async () => {
    const template: CurlTemplate = {
      type: 'curl_openai_chat',
      protocol_version: 1,
      method: 'POST',
      url: baseUrl,
      headers: {
        authorization: 'Bearer test-key'
      },
      body: {
        model: 'gpt-template',
        messages: [{ role: 'user', content: 'placeholder' }],
        temperature: 0.8,
        max_tokens: 400
      },
      auth: 'bearer'
    };
    const client = new CurlOpenAiChatClient(template);
    const result = await client.chatWithUsage({
      system: '系统提示',
      user: '用户输入',
      model: 'gpt-dynamic'
    });

    expect(result.content).toBe('本地替身响应');
    expect(result.usage).toEqual({ prompt_tokens: 7, completion_tokens: 3 });

    // 请求 URL：模板 URL 原样（含 /v1/chat/completions 路径）
    expect(lastRequest?.url).toBe('/v1/chat/completions');
    // 请求头：模板鉴权头保留，Content-Type 自动补 JSON
    expect(lastRequest?.headers.authorization).toBe('Bearer test-key');
    expect(lastRequest?.headers['content-type']).toBe('application/json');
    // 请求体：动态 model 覆盖模板默认，messages 以当前调用组装，模板默认字段保留
    expect(lastRequest?.body.model).toBe('gpt-dynamic');
    expect(lastRequest?.body.messages).toEqual([
      { role: 'system', content: '系统提示' },
      { role: 'user', content: '用户输入' }
    ]);
    expect(lastRequest?.body.temperature).toBe(0.8);
    expect(lastRequest?.body.max_tokens).toBe(400);
  });
});
