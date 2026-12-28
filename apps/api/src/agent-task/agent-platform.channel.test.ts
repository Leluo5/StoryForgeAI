import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AGENT_TASK_ERROR_CODES } from '@storyforge/contracts';
import { AgentChannelRegistry } from '../collab/channel/agent-channel.registry';
import { CozeChannel, type CozeChannelEnv } from '../collab/channel/coze.channel';
import { FlowiseChannel, type FlowiseChannelEnv } from '../collab/channel/flowise.channel';
import { AgentPlatformChannel } from './agent-platform.channel';

const cozeEnv: CozeChannelEnv = {
  COZE_API_BASE: 'https://api.coze.example.com',
  COZE_PAT: 'pat-secret-123456',
  COZE_BOT_ID: 'bot-1',
  COLLAB_HTTP_TIMEOUT_MS: 5_000
};

const flowiseEnv: FlowiseChannelEnv = {
  FLOWISE_BASE_URL: 'https://flowise.example.com',
  FLOWISE_API_KEY: 'flowise-secret-key',
  COLLAB_HTTP_TIMEOUT_MS: 5_000
};

const chatOk = {
  ok: true,
  status: 200,
  headers: { get: () => null },
  json: async () => ({ code: 0, data: { id: 'chat-1', conversation_id: 'conv-1' } })
};
const retrieveOk = {
  ok: true,
  status: 200,
  headers: { get: () => null },
  json: async () => ({ code: 0, data: { status: 'completed' } })
};
const answerOk = (content: string) => ({
  ok: true,
  status: 200,
  headers: { get: () => null },
  json: async () => ({ code: 0, data: [{ role: 'assistant', type: 'answer', content }] })
});

function buildRegistry(): AgentChannelRegistry {
  const registry = new AgentChannelRegistry();
  registry.register(new CozeChannel(cozeEnv));
  registry.register(new FlowiseChannel(flowiseEnv));
  return registry;
}

describe('CozeChannel.invokeTurn（P1-1 多轮会话标识）', () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('首轮不带 conversation_id，回传 conversation_id 供持久化', async () => {
    fetchMock
      .mockResolvedValueOnce(chatOk)
      .mockResolvedValueOnce(retrieveOk)
      .mockResolvedValueOnce(answerOk('第一轮回答'));

    const channel = new CozeChannel(cozeEnv);
    const result = await channel.invokeTurn({
      author_id: 'author-1',
      sessionId: 'session-1',
      workId: 'work-1',
      platformSessionRef: {},
      instruction: '续写下一段',
      context: { chapter_title: '第一章' }
    });

    expect(result.rawText).toBe('第一轮回答');
    expect(result.platformSessionRef).toEqual({ provider: 'coze', conversation_id: 'conv-1' });

    const [, init] = fetchMock.mock.calls[0]!;
    const body = JSON.parse(String((init as RequestInit).body));
    expect(body.bot_id).toBe('bot-1');
    expect(body).not.toHaveProperty('conversation_id');
    const payload = JSON.parse(body.additional_messages[0].content);
    expect(payload.instruction).toBe('续写下一段');
    expect(payload.context).toEqual({ chapter_title: '第一章' });
    expect(payload).not.toHaveProperty('contextSummary');
  });

  it('后续轮次沿用已持久化的 conversation_id', async () => {
    fetchMock
      .mockResolvedValueOnce(chatOk)
      .mockResolvedValueOnce(retrieveOk)
      .mockResolvedValueOnce(answerOk('第二轮回答'));

    const channel = new CozeChannel(cozeEnv);
    await channel.invokeTurn({
      author_id: 'author-1',
      sessionId: 'session-1',
      platformSessionRef: { provider: 'coze', conversation_id: 'conv-1' },
      instruction: '再加一点冲突',
      context: {}
    });

    const [, init] = fetchMock.mock.calls[0]!;
    const body = JSON.parse(String((init as RequestInit).body));
    expect(body.conversation_id).toBe('conv-1');
  });

  it('切回平台新建会话时把本地上下文摘要带入首轮', async () => {
    fetchMock
      .mockResolvedValueOnce(chatOk)
      .mockResolvedValueOnce(retrieveOk)
      .mockResolvedValueOnce(answerOk('已承接模型结果'));

    const channel = new CozeChannel(cozeEnv);
    await channel.invokeTurn({
      author_id: 'author-1',
      sessionId: 'session-1',
      platformSessionRef: {},
      instruction: '继续完善',
      context: {},
      contextSummary: '第 1 轮 用户：写一段雨夜\n第 1 轮 助手：模型回答内容'
    });

    const [, init] = fetchMock.mock.calls[0]!;
    const body = JSON.parse(String((init as RequestInit).body));
    expect(body).not.toHaveProperty('conversation_id');
    const payload = JSON.parse(body.additional_messages[0].content);
    expect(payload.contextSummary).toContain('模型回答内容');
  });

  it('Agent 级 bot_id 覆盖环境变量（非敏感标识）', async () => {
    fetchMock
      .mockResolvedValueOnce(chatOk)
      .mockResolvedValueOnce(retrieveOk)
      .mockResolvedValueOnce(answerOk('ok'));

    const channel = new CozeChannel(cozeEnv);
    await channel.invokeTurn({
      author_id: 'author-1',
      sessionId: 'session-1',
      botId: 'bot-from-agent',
      platformSessionRef: {},
      instruction: 'hi',
      context: {}
    });

    const [, init] = fetchMock.mock.calls[0]!;
    const body = JSON.parse(String((init as RequestInit).body));
    expect(body.bot_id).toBe('bot-from-agent');
  });
});

describe('FlowiseChannel.invokeTurn（P1-1 多轮会话标识）', () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('首轮生成新 sessionId 并回传；后续轮次沿用固定 sessionId', async () => {
    fetchMock.mockResolvedValue({
      ok: true,
      status: 200,
      headers: { get: () => null },
      json: async () => ({ text: 'Flowise 回答' })
    });

    const channel = new FlowiseChannel(flowiseEnv);
    const first = await channel.invokeTurn({
      author_id: 'author-1',
      sessionId: 'session-1',
      chatflowId: 'cf-1',
      platformSessionRef: {},
      instruction: '开始任务',
      context: { chapter_title: '第一章' },
      contextSummary: '本地摘要'
    });

    expect(first.platformSessionRef?.provider).toBe('flowise');
    const sessionId = String(first.platformSessionRef?.session_id);
    expect(sessionId.startsWith('flowise-session-1-')).toBe(true);

    const firstBody = JSON.parse(String((fetchMock.mock.calls[0]![1] as RequestInit).body));
    expect(firstBody.question).toBe('开始任务');
    expect(firstBody.history).toEqual([]);
    expect(firstBody.overrideConfig.sessionId).toBe(sessionId);
    const injected = JSON.parse(firstBody.overrideConfig.systemMessagePrompt);
    expect(injected.contextSummary).toBe('本地摘要');

    const second = await channel.invokeTurn({
      author_id: 'author-1',
      sessionId: 'session-1',
      chatflowId: 'cf-1',
      platformSessionRef: first.platformSessionRef ?? {},
      instruction: '继续',
      context: {}
    });
    expect(second.platformSessionRef).toEqual(first.platformSessionRef);
    const secondBody = JSON.parse(String((fetchMock.mock.calls[1]![1] as RequestInit).body));
    expect(secondBody.overrideConfig.sessionId).toBe(sessionId);
  });

  it('缺少 chatflowId 抛 COLLAB_CHANNEL_NOT_CONFIGURED（不请求上游）', async () => {
    const channel = new FlowiseChannel(flowiseEnv);
    await expect(
      channel.invokeTurn({
        author_id: 'author-1',
        sessionId: 'session-1',
        platformSessionRef: {},
        instruction: 'hi',
        context: {}
      })
    ).rejects.toMatchObject({ code: 'COLLAB_CHANNEL_NOT_CONFIGURED' });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('AgentPlatformChannel（P1-1 / P1-2 适配与错误分类）', () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('Coze HTTP 429 分类为 PLATFORM_USAGE_LIMITED 并保留 Retry-After/状态码', async () => {
    fetchMock.mockResolvedValue({
      ok: false,
      status: 429,
      headers: { get: (name: string) => (name === 'retry-after' ? '15' : null) }
    });
    const channel = new AgentPlatformChannel(buildRegistry());
    const outcome = await channel.invokeTurn({
      authorId: 'author-1',
      sessionId: 'session-1',
      workId: 'work-1',
      agent: { platform: 'coze', platform_config: { bot_id: 'bot-1' } },
      platformSessionRef: {},
      instruction: '继续',
      context: {}
    });
    expect(outcome).toEqual({
      ok: false,
      error: {
        code: AGENT_TASK_ERROR_CODES.PLATFORM_USAGE_LIMITED,
        message: expect.stringContaining('Coze 返回 429'),
        channel: 'platform',
        upstream_status: 429,
        retry_after: 15
      }
    });
    expect(JSON.stringify(outcome)).not.toContain('pat-secret-123456');
  });

  it('Coze HTTP 401 分类为 PLATFORM_AUTH_FAILED（不触发回退）', async () => {
    fetchMock.mockResolvedValue({
      ok: false,
      status: 401,
      headers: { get: () => null }
    });
    const channel = new AgentPlatformChannel(buildRegistry());
    const outcome = await channel.invokeTurn({
      authorId: 'author-1',
      sessionId: 'session-1',
      workId: null,
      agent: { platform: 'coze', platform_config: {} },
      platformSessionRef: {},
      instruction: '继续',
      context: {}
    });
    expect(outcome).toMatchObject({
      ok: false,
      error: { code: AGENT_TASK_ERROR_CODES.PLATFORM_AUTH_FAILED, upstream_status: 401 }
    });
    expect(JSON.stringify(outcome)).not.toContain('pat-secret-123456');
  });

  it('网络错误分类为 PLATFORM_NETWORK', async () => {
    fetchMock.mockRejectedValue(new TypeError('fetch failed'));
    const channel = new AgentPlatformChannel(buildRegistry());
    const outcome = await channel.invokeTurn({
      authorId: 'author-1',
      sessionId: 'session-1',
      workId: null,
      agent: { platform: 'flowise', platform_config: { flowise_chatflow_id: 'cf-1' } },
      platformSessionRef: {},
      instruction: '继续',
      context: {}
    });
    expect(outcome).toMatchObject({
      ok: false,
      error: { code: AGENT_TASK_ERROR_CODES.PLATFORM_NETWORK }
    });
  });

  it('mock 平台属于平台通道：返回确定性结果并维持 mock 会话标识', async () => {
    const channel = new AgentPlatformChannel(buildRegistry());
    const first = await channel.invokeTurn({
      authorId: 'author-1',
      sessionId: 'session-1',
      workId: null,
      agent: { platform: 'mock' },
      platformSessionRef: {},
      instruction: '写一段雨夜',
      context: {}
    });
    expect(first).toMatchObject({
      ok: true,
      model: 'mock',
      content: expect.stringContaining('写一段雨夜'),
      platformSessionRef: { provider: 'mock', session_id: 'mock-session-1' }
    });
    if (first.ok) {
      const second = await channel.invokeTurn({
        authorId: 'author-1',
        sessionId: 'session-1',
        workId: null,
        agent: { platform: 'mock' },
        platformSessionRef: first.platformSessionRef ?? {},
        instruction: '继续',
        context: {}
      });
      expect(second).toMatchObject({
        ok: true,
        platformSessionRef: { provider: 'mock', session_id: 'mock-session-1' }
      });
    }
  });

  it('未知平台或不支持多轮的通道归为 PLATFORM_UPSTREAM（不触发回退）', async () => {
    const registry = new AgentChannelRegistry();
    const channel = new AgentPlatformChannel(registry);
    const outcome = await channel.invokeTurn({
      authorId: 'author-1',
      sessionId: 'session-1',
      workId: null,
      agent: { platform: 'coze' },
      platformSessionRef: {},
      instruction: 'hi',
      context: {}
    });
    expect(outcome).toMatchObject({
      ok: false,
      error: { code: AGENT_TASK_ERROR_CODES.PLATFORM_UPSTREAM, channel: 'platform' }
    });

    const unsupported = await channel.invokeTurn({
      authorId: 'author-1',
      sessionId: 'session-1',
      workId: null,
      agent: { platform: 'unknown-platform' },
      platformSessionRef: {},
      instruction: 'hi',
      context: {}
    });
    expect(unsupported).toMatchObject({
      ok: false,
      error: { code: AGENT_TASK_ERROR_CODES.PLATFORM_UPSTREAM }
    });
  });
});
