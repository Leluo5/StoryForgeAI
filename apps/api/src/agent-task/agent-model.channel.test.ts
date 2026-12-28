import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ServiceUnavailableException } from '@nestjs/common';
import { AGENT_TASK_ERROR_CODES, type EffectiveModelResponse } from '@storyforge/contracts';
import { AgentModelChannel, type ProviderCredentialsResolver } from './agent-model.channel';
import { AGENT_TASK_PROMPT_TEMPLATES } from './agent-task.prompt';
import type { ModelResolutionService } from '../model/model-resolution.service';
import type { ModelConnectionService } from '../model/model-connection.service';

const providerResolution: EffectiveModelResponse = {
  model_catalog_id: '00000000-0000-4000-8000-000000000101',
  provider: 'openai',
  model_id: 'gpt-4o-mini',
  connection_type: 'provider',
  source_scope: 'function',
  source_ref: 'agent-1',
  fallback_reasons: []
};

const curlResolution: EffectiveModelResponse = {
  model_catalog_id: '00000000-0000-4000-8000-000000000102',
  provider: 'other',
  model_id: 'custom-model',
  connection_type: 'curl_openai_chat',
  source_scope: 'global',
  source_ref: null,
  fallback_reasons: []
};

const agentProfile = {
  id: 'agent-1',
  author_id: 'author-1',
  model_config: {
    system_prompt: '你是作者的自定义助手，只输出简短建议。',
    temperature: 0.3,
    max_tokens: 512
  }
};

const credentialsResolver: ProviderCredentialsResolver = () => ({
  baseUrl: 'https://llm.example.com',
  apiKey: 'sk-test-secret-123456',
  model: 'placeholder-model',
  maxRetries: 0
});

function okJson(content: string) {
  return {
    ok: true,
    status: 200,
    headers: { get: () => 'application/json' },
    json: async () => ({
      choices: [{ message: { content } }],
      usage: { prompt_tokens: 10, completion_tokens: 5 }
    }),
    text: async () => JSON.stringify({ choices: [{ message: { content } }] })
  };
}

function buildChannel(options: {
  resolveAgent?: ReturnType<typeof vi.fn>;
  getConnectionTemplate?: ReturnType<typeof vi.fn>;
  credentials?: ProviderCredentialsResolver | null;
} = {}) {
  const resolveAgent = options.resolveAgent ?? vi.fn().mockResolvedValue(providerResolution);
  const getConnectionTemplate = options.getConnectionTemplate ?? vi.fn();
  const resolutionService = { resolveAgent } as unknown as ModelResolutionService;
  const connectionService = {
    getConnectionTemplate
  } as unknown as ModelConnectionService;
  const channel = new AgentModelChannel(
    resolutionService,
    connectionService,
    options.credentials === null ? () => undefined : options.credentials ?? credentialsResolver
  );
  return { channel, resolveAgent, getConnectionTemplate };
}

describe('AgentModelChannel.resolveModel（P1-4 解析链）', () => {
  it('调用 resolveAgent(authorId, agentId, workId) 返回解析结果', async () => {
    const { channel, resolveAgent } = buildChannel();
    const outcome = await channel.resolveModel('author-1', 'agent-1', 'work-1');
    expect(resolveAgent).toHaveBeenCalledWith('author-1', 'agent-1', 'work-1');
    expect(outcome).toEqual({ ok: true, resolution: providerResolution });
  });

  it('模型未配置 / 停用无可用回退时返回 MODEL_NOT_CONFIGURED', async () => {
    const { channel } = buildChannel({
      resolveAgent: vi
        .fn()
        .mockRejectedValue(
          new ServiceUnavailableException({
            code: 'MODEL_NOT_CONFIGURED',
            message: '未配置可用模型，已尝试层级：function、work、global（含旧配置兜底）'
          })
        )
    });
    const outcome = await channel.resolveModel('author-1', 'agent-1', 'work-1');
    expect(outcome).toMatchObject({
      ok: false,
      error: {
        code: AGENT_TASK_ERROR_CODES.MODEL_NOT_CONFIGURED,
        channel: 'model'
      }
    });
  });
});

describe('AgentModelChannel.invokeTurn（P1-4 提示词与执行）', () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('Agent 本地 system_prompt 优先；携带任务上下文、对话历史与当前消息；透传模型与参数', async () => {
    fetchMock.mockResolvedValue(okJson('模型回答'));
    const { channel } = buildChannel();

    const outcome = await channel.invokeTurn({
      authorId: 'author-1',
      agent: agentProfile,
      scope: 'chapter',
      workId: 'work-1',
      chapterId: 'chapter-1',
      context: { chapter_title: '第一章' },
      history: [
        { turn_no: 1, role: 'user', content: '先写开头', status: 'succeeded' },
        { turn_no: 1, role: 'assistant', content: '旧回答', status: 'succeeded' }
      ],
      currentMessage: '继续写冲突',
      resolution: providerResolution
    });

    expect(outcome).toMatchObject({
      ok: true,
      content: '模型回答',
      modelCatalogId: providerResolution.model_catalog_id,
      modelId: 'gpt-4o-mini'
    });

    const [url, init] = fetchMock.mock.calls[0]!;
    expect(String(url)).toBe('https://llm.example.com/v1/chat/completions');
    const body = JSON.parse(String((init as RequestInit).body));
    expect(body.model).toBe('gpt-4o-mini');
    expect(body.temperature).toBe(0.3);
    expect(body.max_tokens).toBe(512);
    expect(body.messages[0]).toEqual({
      role: 'system',
      content: '你是作者的自定义助手，只输出简短建议。'
    });
    const userPrompt = String(body.messages[1].content);
    expect(userPrompt).toContain('<TASK_CONTEXT>');
    expect(userPrompt).toContain('第一章');
    expect(userPrompt).toContain('第 1 轮 用户：先写开头');
    expect(userPrompt).toContain('第 1 轮 助手：旧回答');
    expect(userPrompt).toContain('<CURRENT_MESSAGE>');
    expect(userPrompt).toContain('继续写冲突');
  });

  it('system_prompt 为空时使用任务模板并按 scope 选择', async () => {
    fetchMock.mockResolvedValue(okJson('剧情建议'));
    const { channel } = buildChannel();

    const outcome = await channel.invokeTurn({
      authorId: 'author-1',
      agent: { id: 'agent-1', author_id: 'author-1', model_config: { system_prompt: '', temperature: 0.7, max_tokens: 2048 } },
      scope: 'plot',
      workId: null,
      chapterId: null,
      context: {},
      history: [],
      currentMessage: '设计下一章冲突',
      resolution: providerResolution
    });

    expect(outcome.ok).toBe(true);
    const body = JSON.parse(String((fetchMock.mock.calls[0]![1] as RequestInit).body));
    expect(body.messages[0].content).toBe(AGENT_TASK_PROMPT_TEMPLATES.plot);
  });

  it('Provider 凭据缺失返回 MODEL_NOT_CONFIGURED 且不发请求', async () => {
    const { channel } = buildChannel({ credentials: null });
    const outcome = await channel.invokeTurn({
      authorId: 'author-1',
      agent: agentProfile,
      scope: 'chapter',
      workId: null,
      chapterId: null,
      context: {},
      history: [],
      currentMessage: '继续',
      resolution: providerResolution
    });
    expect(outcome).toMatchObject({
      ok: false,
      error: { code: AGENT_TASK_ERROR_CODES.MODEL_NOT_CONFIGURED, channel: 'model' }
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('Provider 上游失败映射为 MODEL_PROVIDER_ERROR 并保留状态码', async () => {
    fetchMock.mockResolvedValue({
      ok: false,
      status: 401,
      headers: { get: () => null },
      text: async () => 'invalid token Bearer sk-leak-secret-999'
    });
    const { channel } = buildChannel();
    const outcome = await channel.invokeTurn({
      authorId: 'author-1',
      agent: agentProfile,
      scope: 'chapter',
      workId: null,
      chapterId: null,
      context: {},
      history: [],
      currentMessage: '继续',
      resolution: providerResolution
    });
    expect(outcome).toMatchObject({
      ok: false,
      error: {
        code: AGENT_TASK_ERROR_CODES.MODEL_PROVIDER_ERROR,
        channel: 'model',
        upstream_status: 401
      }
    });
    if (!outcome.ok) {
      expect(outcome.error.message).not.toContain('sk-leak-secret-999');
    }
  });

  it('cURL 条目解密模板并按模板 URL/鉴权头执行（凭据不落结果）', async () => {
    const template = {
      type: 'curl_openai_chat',
      protocol_version: 1,
      method: 'POST',
      url: 'https://curl.example.com/v1/chat/completions',
      headers: { Authorization: 'Bearer curl-secret-token' },
      body: { model: 'placeholder', messages: [] },
      auth: 'bearer'
    };
    fetchMock.mockResolvedValue({
      ok: true,
      status: 200,
      headers: { get: (name: string) => (name === 'content-type' ? 'application/json' : null) },
      text: async () => JSON.stringify({ choices: [{ message: { content: 'cURL 回答' } }] }),
      json: async () => ({ choices: [{ message: { content: 'cURL 回答' } }] })
    });
    const { channel, getConnectionTemplate } = buildChannel({
      getConnectionTemplate: vi
        .fn()
        .mockResolvedValue({ template: JSON.stringify(template), summary: {} })
    });

    const outcome = await channel.invokeTurn({
      authorId: 'author-1',
      agent: { id: 'agent-1', author_id: 'author-1', model_config: {} },
      scope: 'editor',
      workId: 'work-1',
      chapterId: null,
      context: {},
      history: [],
      currentMessage: '润色这段',
      resolution: curlResolution
    });

    expect(getConnectionTemplate).toHaveBeenCalledWith(
      'author-1',
      curlResolution.model_catalog_id
    );
    expect(outcome).toMatchObject({
      ok: true,
      content: 'cURL 回答',
      modelCatalogId: curlResolution.model_catalog_id,
      modelId: 'custom-model'
    });
    expect(JSON.stringify(outcome)).not.toContain('curl-secret-token');

    const [url, init] = fetchMock.mock.calls[0]!;
    expect(String(url)).toBe(template.url);
    expect((init as RequestInit).headers).toMatchObject({
      Authorization: 'Bearer curl-secret-token'
    });
    const body = JSON.parse(String((init as RequestInit).body));
    expect(body.model).toBe('custom-model');
    expect(body.messages[0].content).toBe(AGENT_TASK_PROMPT_TEMPLATES.editor);
  });

  it('cURL 模板解密失败返回 MODEL_NOT_CONFIGURED（不回退平台/mock）', async () => {
    const { channel } = buildChannel({
      getConnectionTemplate: vi.fn().mockRejectedValue(new Error('解密失败'))
    });
    const outcome = await channel.invokeTurn({
      authorId: 'author-1',
      agent: { id: 'agent-1', author_id: 'author-1', model_config: {} },
      scope: 'editor',
      workId: 'work-1',
      chapterId: null,
      context: {},
      history: [],
      currentMessage: '润色',
      resolution: curlResolution
    });
    expect(outcome).toMatchObject({
      ok: false,
      error: { code: AGENT_TASK_ERROR_CODES.MODEL_NOT_CONFIGURED, channel: 'model' }
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('cURL 上游 401 映射为 MODEL_PROVIDER_ERROR 且不泄露模板凭据', async () => {
    const template = {
      type: 'curl_openai_chat',
      protocol_version: 1,
      method: 'POST',
      url: 'https://curl.example.com/v1/chat/completions',
      headers: { Authorization: 'Bearer curl-secret-token' },
      body: { model: 'placeholder', messages: [] },
      auth: 'bearer'
    };
    fetchMock.mockResolvedValue({
      ok: false,
      status: 401,
      headers: { get: () => null },
      text: async () => 'unauthorized Bearer curl-leak-secret'
    });
    const { channel } = buildChannel({
      getConnectionTemplate: vi
        .fn()
        .mockResolvedValue({ template: JSON.stringify(template), summary: {} })
    });
    const outcome = await channel.invokeTurn({
      authorId: 'author-1',
      agent: { id: 'agent-1', author_id: 'author-1', model_config: {} },
      scope: 'editor',
      workId: null,
      chapterId: null,
      context: {},
      history: [],
      currentMessage: '润色',
      resolution: curlResolution
    });
    expect(outcome).toMatchObject({
      ok: false,
      error: {
        code: AGENT_TASK_ERROR_CODES.MODEL_PROVIDER_ERROR,
        channel: 'model',
        upstream_status: 401
      }
    });
    if (!outcome.ok) {
      expect(outcome.error.message).not.toContain('curl-leak-secret');
      expect(outcome.error.message).not.toContain('curl-secret-token');
    }
  });
});
