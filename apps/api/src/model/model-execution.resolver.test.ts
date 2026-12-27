// 模型配置中心 P3 · ModelExecutionResolver 单测
// 覆盖：开关门控（关闭零变化）、解析成功、解析失败 fail-open、cURL 条目跳过、入口映射。
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { ModelExecutionResolver } from './model-execution.resolver';
import { ModelResolutionService } from './model-resolution.service';
import { env } from '../config/env';
import type { EffectiveModelResponse } from '@storyforge/contracts';

function makeResolution(overrides: Partial<EffectiveModelResponse> = {}): EffectiveModelResponse {
  return {
    model_catalog_id: 'catalog-1',
    provider: 'openai',
    model_id: 'glm-4-plus',
    connection_type: 'provider',
    source_scope: 'function',
    source_ref: 'chapter',
    fallback_reasons: [],
    ...overrides
  };
}

function makeService(impl: Partial<Record<string, unknown>> = {}): ModelResolutionService {
  return {
    resolveBuiltIn: vi.fn(),
    resolveAgent: vi.fn(),
    resolveWorkflow: vi.fn(),
    resolveKnowledgeAgent: vi.fn(),
    ...impl
  } as unknown as ModelResolutionService;
}

describe('ModelExecutionResolver', () => {
  const originalFlag = env.MODEL_CONFIG_CENTER;

  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('开关关闭时恒返回 null，且不触发解析服务（零行为变化）', async () => {
    env.MODEL_CONFIG_CENTER = false;
    const service = makeService();
    const resolver = new ModelExecutionResolver(service);

    const result = await resolver.resolveForExecution({ authorId: 'a', scope: 'chapter', workId: 'w' });
    expect(result).toBeNull();
    expect(service.resolveBuiltIn).not.toHaveBeenCalled();
  });

  it('开关开启时按内置功能键解析并返回 model 与快照', async () => {
    env.MODEL_CONFIG_CENTER = true;
    const service = makeService({ resolveBuiltIn: vi.fn(async () => makeResolution()) });
    const resolver = new ModelExecutionResolver(service);

    const result = await resolver.resolveForExecution({ authorId: 'a', scope: 'chapter', workId: 'w' });
    expect(result?.model).toBe('glm-4-plus');
    expect(result?.resolution).toEqual(expect.objectContaining({ model_id: 'glm-4-plus' }));
    expect(service.resolveBuiltIn).toHaveBeenCalledWith('a', 'w', 'chapter');
  });

  it('Agent 入口调用 resolveAgent 并携带 workId', async () => {
    env.MODEL_CONFIG_CENTER = true;
    const service = makeService({
      resolveAgent: vi.fn(async () => makeResolution({ source_ref: 'agent-1' }))
    });
    const resolver = new ModelExecutionResolver(service);

    const result = await resolver.resolveForExecution({ authorId: 'a', scope: 'agent', agentId: 'agent-1', workId: 'w' });
    expect(result?.model).toBe('glm-4-plus');
    expect(service.resolveAgent).toHaveBeenCalledWith('a', 'agent-1', 'w');
  });

  it('工作流入口调用 resolveWorkflow 并携带 workId', async () => {
    env.MODEL_CONFIG_CENTER = true;
    const service = makeService({
      resolveWorkflow: vi.fn(async () => makeResolution({ source_ref: 'wf-1' }))
    });
    const resolver = new ModelExecutionResolver(service);

    const result = await resolver.resolveForExecution({ authorId: 'a', scope: 'workflow', workflowId: 'wf-1', workId: 'w' });
    expect(result?.model).toBe('glm-4-plus');
    expect(service.resolveWorkflow).toHaveBeenCalledWith('a', 'wf-1', 'w');
  });

  it('知识库库务入口调用 resolveKnowledgeAgent（不携带 workId）', async () => {
    env.MODEL_CONFIG_CENTER = true;
    const service = makeService({
      resolveKnowledgeAgent: vi.fn(async () => makeResolution({ source_scope: 'knowledge_agent', source_ref: null }))
    });
    const resolver = new ModelExecutionResolver(service);

    const result = await resolver.resolveForExecution({ authorId: 'a', scope: 'knowledge_agent' });
    expect(result?.model).toBe('glm-4-plus');
    expect(service.resolveKnowledgeAgent).toHaveBeenCalledWith('a');
  });

  it('解析失败（MODEL_NOT_CONFIGURED）时 fail-open 返回 null，不向上抛', async () => {
    env.MODEL_CONFIG_CENTER = true;
    const service = makeService({
      resolveBuiltIn: vi.fn(async () => {
        throw new Error('MODEL_NOT_CONFIGURED');
      })
    });
    const resolver = new ModelExecutionResolver(service);

    const result = await resolver.resolveForExecution({ authorId: 'a', scope: 'plot', workId: 'w' });
    expect(result).toBeNull();
  });

  it('cURL 条目（已适配 scope）返回解析结果（P3b 运行时适配）', async () => {
    env.MODEL_CONFIG_CENTER = true;
    const service = makeService({
      resolveBuiltIn: vi.fn(async () => makeResolution({ connection_type: 'curl_openai_chat' }))
    });
    const resolver = new ModelExecutionResolver(service);

    const result = await resolver.resolveForExecution({ authorId: 'a', scope: 'chapter', workId: 'w' });
    expect(result?.model).toBe('glm-4-plus');
    expect(result?.resolution.connection_type).toBe('curl_openai_chat');
    expect(result?.resolution.model_catalog_id).toBe('catalog-1');
  });

  it('cURL 条目在未适配 scope 返回 null（不伪造覆盖，回落既有 env 模型）', async () => {
    env.MODEL_CONFIG_CENTER = true;
    const service = makeService({
      resolveBuiltIn: vi.fn(async () => makeResolution({ connection_type: 'curl_openai_chat' }))
    });
    const resolver = new ModelExecutionResolver(service);

    for (const scope of ['character'] as const) {
      const result = await resolver.resolveForExecution({ authorId: 'a', scope, workId: 'w' });
      expect(result).toBeNull();
    }
  });

  it('cURL 条目在已适配 scope 返回解析结果（plot/editor/character_map/chat_room，P3b 运行时适配）', async () => {
    env.MODEL_CONFIG_CENTER = true;
    const service = makeService({
      resolveBuiltIn: vi.fn(async () => makeResolution({ connection_type: 'curl_openai_chat' }))
    });
    const resolver = new ModelExecutionResolver(service);

    for (const scope of ['plot', 'editor', 'character_map', 'chat_room'] as const) {
      const result = await resolver.resolveForExecution({ authorId: 'a', scope, workId: 'w' });
      expect(result?.model).toBe('glm-4-plus');
      expect(result?.resolution.connection_type).toBe('curl_openai_chat');
      expect(result?.resolution.model_catalog_id).toBe('catalog-1');
    }
  });

  it('cURL 条目在 knowledge_agent scope 返回解析结果（P3b 库务运行时适配）', async () => {
    env.MODEL_CONFIG_CENTER = true;
    const service = makeService({
      resolveKnowledgeAgent: vi.fn(async () => makeResolution({ connection_type: 'curl_openai_chat' }))
    });
    const resolver = new ModelExecutionResolver(service);

    const result = await resolver.resolveForExecution({ authorId: 'a', scope: 'knowledge_agent' });
    expect(result?.model).toBe('glm-4-plus');
    expect(result?.resolution.connection_type).toBe('curl_openai_chat');
    expect(result?.resolution.model_catalog_id).toBe('catalog-1');
  });

  it('角色建图 / 聊天室 / 选区等内置功能键均映射到 resolveBuiltIn 对应功能键', async () => {
    env.MODEL_CONFIG_CENTER = true;
    const service = makeService({ resolveBuiltIn: vi.fn(async () => makeResolution()) });
    const resolver = new ModelExecutionResolver(service);

    for (const scope of ['character_map', 'chat_room', 'editor', 'role_profile'] as const) {
      await resolver.resolveForExecution({ authorId: 'a', scope, workId: 'w' });
      expect(service.resolveBuiltIn).toHaveBeenLastCalledWith('a', 'w', scope);
    }
  });

  afterAll(() => {
    env.MODEL_CONFIG_CENTER = originalFlag;
  });
});
