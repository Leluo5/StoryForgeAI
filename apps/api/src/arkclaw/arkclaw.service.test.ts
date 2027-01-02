import { HttpException } from '@nestjs/common';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ArkClawService } from './arkclaw.service';
import { parsePublicHttpUrl } from './arkclaw-a2a-url';

const endpoint = 'https://arkclaw.invalid/a2a/jsonrpc?apikey=fake-key&clawId=fake-claw';

/** v1.0 成功报文：result.task.artifacts（正式回答取 name === 'reply' 的 parts） */
function completed(parts: unknown[] = [{ kind: 'text', text: '完整回答' }], taskState = 'TASK_STATE_COMPLETED') {
  return {
    jsonrpc: '2.0', id: 'upstream-1',
    result: {
      task: {
        id: 'task-1',
        status: { state: taskState },
        artifacts: [{ name: 'reply', parts }]
      }
    }
  };
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

async function capture(promise: Promise<unknown>): Promise<HttpException> {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(HttpException);
    return error as HttpException;
  }
  throw new Error('Expected an HttpException');
}

afterEach(() => {
  vi.useRealTimers();
});

describe('ArkClawService（A2A v1.0 默认）', () => {
  it('sends SendMessage without contextId and joins reply artifact text parts', async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse(completed([
      { kind: 'text', text: '第一段\n' }, { kind: 'file', url: 'https://files.invalid/a' }, { kind: 'text', text: '第二段' }
    ])));
    const service = new ArkClawService(endpoint, fetchMock);

    await expect(service.chat('请介绍自己')).resolves.toEqual({ answer: '第一段\n第二段' });
    const [calledUrl, init] = fetchMock.mock.calls.at(0)! as [string, RequestInit];
    const body = JSON.parse(String(init.body));
    expect(calledUrl).toBe(endpoint);
    expect(init.method).toBe('POST');
    expect(init.signal).toBeInstanceOf(AbortSignal);
    expect(body).toEqual({
      jsonrpc: '2.0', id: expect.any(String), method: 'SendMessage',
      params: { message: { parts: [{ kind: 'text', text: '请介绍自己' }], messageId: expect.any(String), role: 'user' } }
    });
    expect(body.id).toMatch(/^[0-9a-f-]{36}$/);
    expect(body.params.message.messageId).toMatch(/^[0-9a-f-]{36}$/);
    expect(body.id).not.toBe(body.params.message.messageId);
    expect(body.params.message).not.toHaveProperty('contextId');
    expect((init.headers as Record<string, string>).Authorization).toBeUndefined();
  });

  it('非 reply 的 artifacts 文本也可作为回答兜底（规范只要求从 artifacts 取）', async () => {
    const payload = {
      jsonrpc: '2.0', id: 'upstream-1',
      result: {
        task: {
          id: 'task-1',
          status: { state: 'TASK_STATE_COMPLETED' },
          artifacts: [{ parts: [{ kind: 'text', text: '无命名 artifact 的回答' }] }]
        }
      }
    };
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse(payload));
    await expect(new ArkClawService(endpoint, fetchMock).chat('问题')).resolves.toEqual({
      answer: '无命名 artifact 的回答'
    });
    void completed;
  });

  it('returns 503 without fetching when the endpoint is absent', async () => {
    const fetchMock = vi.fn();
    const error = await capture(new ArkClawService(undefined, fetchMock).chat('问题'));
    expect(error.getStatus()).toBe(503);
    expect(error.message).toBe('ArkClaw 服务尚未配置');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('maps upstream HTTP failures to a fixed 502 without leaking the endpoint', async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({ secret: 'must-not-leak' }, 401));
    const error = await capture(new ArkClawService(endpoint, fetchMock).chat('问题'));
    expect(error.getStatus()).toBe(502);
    expect(error.message).toBe('ArkClaw 调用失败');
    expect(error.message).not.toContain('fake-key');
  });

  it('maps network failures to 502', async () => {
    const fetchMock = vi.fn().mockRejectedValue(new TypeError(`fetch failed: ${endpoint}`));
    const error = await capture(new ArkClawService(endpoint, fetchMock).chat('问题'));
    expect(error.getStatus()).toBe(502);
    expect(error.message).toBe('ArkClaw 连接失败，请稍后手动重试');
  });

  it.each([
    { jsonrpc: '2.0', id: '1', error: { code: -1, message: 'secret upstream error' } },
    { ...completed(), error: { code: -1, message: 'result and error must be mutually exclusive' } },
    { result: { task: { id: 'task-1', status: { state: 'TASK_STATE_FAILED' }, artifacts: [{ name: 'reply', parts: [{ kind: 'text', text: '失败' }] }] } } },
    { result: { task: { id: 'task-1', status: { state: 'TASK_STATE_COMPLETED' }, artifacts: [{ name: 'reply', parts: [{ kind: 'file', url: 'https://files.invalid/a' }] }] } } },
    { result: { task: { id: 'task-1', status: { state: 'TASK_STATE_COMPLETED' }, artifacts: [{ name: 'reply', parts: [{ kind: 'text', text: '   ' }] }] } } },
    null
  ])('rejects invalid, failed, or textless upstream payloads with 502', async (payload) => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse(payload));
    const error = await capture(new ArkClawService(endpoint, fetchMock).chat('问题'));
    expect(error.getStatus()).toBe(502);
    expect(error.message).toBe('ArkClaw 返回了无效响应');
  });

  it('maps malformed JSON to an invalid-response 502', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response('{bad json', { status: 200 }));
    const error = await capture(new ArkClawService(endpoint, fetchMock).chat('问题'));
    expect(error.getStatus()).toBe(502);
    expect(error.message).toBe('ArkClaw 返回了无效响应');
  });

  it('aborts at the configured timeout and returns 504', async () => {
    vi.useFakeTimers();
    const fetchMock = vi.fn((_url: URL | RequestInfo, init?: RequestInit) => new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')));
    }));
    const pending = capture(new ArkClawService(endpoint, fetchMock, 1000).chat('问题'));
    await vi.advanceTimersByTimeAsync(1000);
    const error = await pending;
    expect(error.getStatus()).toBe(504);
    expect(error.message).toBe('ArkClaw 调用超时，请稍后手动重试');
  });

  it('鉴权请求头（完整「头名: 值」）透传到 fetch headers；未配置时不发送', async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse(completed()));
    const service = new ArkClawService(endpoint, fetchMock, undefined, undefined, {
      authHeader: 'X-AppKey: secret-value-from-env'
    });
    await service.chat('问题');
    const [, init] = fetchMock.mock.calls.at(0)! as [string, RequestInit];
    expect((init.headers as Record<string, string>)['X-AppKey']).toBe('secret-value-from-env');

    const fetchMock2 = vi.fn().mockResolvedValue(jsonResponse(completed()));
    await new ArkClawService(endpoint, fetchMock2).chat('问题');
    const [, init2] = fetchMock2.mock.calls.at(0)! as [string, RequestInit];
    expect(init2.headers).toEqual({ 'Content-Type': 'application/json', Accept: 'application/json' });
  });

  it('role 可经 options 调整（各实现对取值字符串不一致，规范未统一）', async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse(completed()));
    const service = new ArkClawService(endpoint, fetchMock, undefined, undefined, { role: 'ROLE_USER' });
    await service.chat('问题');
    const [, init] = fetchMock.mock.calls.at(0)! as [string, RequestInit];
    const body = JSON.parse(String(init.body));
    expect(body.params.message.role).toBe('ROLE_USER');
  });
});

describe('ArkClawService（0.3 兼容模式）', () => {
  it('protocolVersion=0.3：message/send + status.message.parts 取答（历史线）', async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({
      jsonrpc: '2.0', id: 'upstream-1',
      result: { kind: 'task', status: { state: 'completed', message: { parts: [{ kind: 'text', text: '0.3 回答' }] } } }
    }));
    const service = new ArkClawService(endpoint, fetchMock, undefined, undefined, { protocolVersion: '0.3' });
    await expect(service.chat('问题')).resolves.toEqual({ answer: '0.3 回答' });
    const [, init] = fetchMock.mock.calls.at(0)! as [string, RequestInit];
    const body = JSON.parse(String(init.body));
    expect(body.method).toBe('message/send');
  });

  it('protocolVersion=0.3：非 completed 状态拒绝', async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({
      jsonrpc: '2.0', id: 'upstream-1',
      result: { kind: 'task', status: { state: 'working', message: { parts: [{ kind: 'text', text: '还在跑' }] } } }
    }));
    const service = new ArkClawService(endpoint, fetchMock, undefined, undefined, { protocolVersion: '0.3' });
    const error = await capture(service.chat('问题'));
    expect(error.getStatus()).toBe(502);
  });
});

describe('ArkClaw 端点 URL 校验（安全约束：拒绝 localhost / 环回 / 私有 / 保留地址）', () => {
  it.each([
    'http://localhost:9000/a2a',
    'https://localhost/a2a',
    'http://api.localhost/a2a',
    'http://127.0.0.1:9000/a2a',
    'http://10.1.2.3/a2a',
    'http://172.16.0.9/a2a',
    'http://192.168.1.1/a2a',
    'http://169.254.169.254/latest/meta-data',
    'http://0.0.0.0/a2a',
    'http://[::1]/a2a',
    'http://[fe80::1]/a2a',
    'http://[fc00::1]/a2a',
    'http://[::ffff:192.168.1.1]/a2a',
    'ftp://arkclaw.example.com/a2a'
  ])('构造即拒绝 %s', (bad) => {
    expect(() => parsePublicHttpUrl(bad)).toThrow();
    expect(() => new ArkClawService(bad, vi.fn())).toThrow();
  });

  it.each([
    'https://arkclaw.example.com/a2a/jsonrpc',
    'https://arkclaw.invalid/a2a/jsonrpc?apikey=x',
    'http://arkclaw.production.example/a2a'
  ])('公网形态放行 %s', (good) => {
    expect(() => parsePublicHttpUrl(good)).not.toThrow();
  });

  it('携带用户名 / 密码的 URL 拒绝（凭据只走鉴权请求头）', () => {
    expect(() => parsePublicHttpUrl('https://user:pass@arkclaw.example.com/a2a')).toThrow(/用户名/);
  });
});

describe('parsePublicHttpUrl 纯函数', () => {
  it('https 公网地址返回 URL 对象', () => {
    const url = parsePublicHttpUrl('https://arkclaw.example.com/a2a/jsonrpc');
    expect(url.protocol).toBe('https:');
    expect(url.hostname).toBe('arkclaw.example.com');
  });
});
