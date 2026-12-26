import { BadRequestException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import { CollabUpstreamError } from './channel/collab-upstream.error';
import type { CozeImportClient } from './coze-import.client';
import { CozeWorkflowAdapter } from './coze-workflow.adapter';
import { FlowiseWorkflowAdapter, type FlowiseWorkflowEnv } from './flowise-workflow.adapter';
import { N8nWorkflowAdapter, type N8nWorkflowEnv } from './n8n-workflow.adapter';
import { WorkflowPlatformRegistry } from './workflow-platform.registry';
import type { WorkflowPlatformRunContext } from './workflow-platform.types';
const NO_CLIENT = undefined as unknown as CozeImportClient;

/** 构造最小运行上下文（供 buildRequest 纯函数断言） */
function makeCtx(overrides: Partial<WorkflowPlatformRunContext> = {}): WorkflowPlatformRunContext {
  return {
    workflowId: 'wf-local-1',
    authorId: 'a-1',
    taskId: 'task-1',
    upstreamId: 'wf-upstream-9',
    platformConfig: { workflow_id: 'wf-upstream-9' },
    parameters: { outline: '三章' },
    ...overrides
  };
}

describe('WorkflowPlatformRegistry', () => {
  it('注册三家适配器并可按平台取用', () => {
    const registry = new WorkflowPlatformRegistry();
    registry.register(new CozeWorkflowAdapter(NO_CLIENT));
    registry.register(new FlowiseWorkflowAdapter({}));
    registry.register(new N8nWorkflowAdapter({}));
    expect(registry.names().sort()).toEqual(['coze', 'flowise', 'n8n']);
    expect(registry.get('n8n').platform).toBe('n8n');
  });

  it('未知平台抛 400 WORKFLOW_PLATFORM_UNSUPPORTED（不静默回落 Coze）', () => {
    const registry = new WorkflowPlatformRegistry();
    registry.register(new CozeWorkflowAdapter(NO_CLIENT));
    expect(() => registry.get('fastgpt')).toThrowError(BadRequestException);
    expect(() => registry.get('fastgpt')).toThrowError(/不支持的工作流平台：fastgpt/);
  });

  it('重复注册同一平台抛错（防装配重复）', () => {
    const registry = new WorkflowPlatformRegistry();
    registry.register(new CozeWorkflowAdapter(NO_CLIENT));
    expect(() => registry.register(new CozeWorkflowAdapter(NO_CLIENT))).toThrowError(/already registered/i);
  });

  it('has 正确区分已注册 / 未注册', () => {
    const registry = new WorkflowPlatformRegistry();
    registry.register(new CozeWorkflowAdapter(NO_CLIENT));
    expect(registry.has('coze')).toBe(true);
    expect(registry.has('n8n')).toBe(false);
  });
});

describe('CozeWorkflowAdapter', () => {
  it('buildRequest 输出既有运行契约 { workflow_id, parameters }', () => {
    const adapter = new CozeWorkflowAdapter(NO_CLIENT);
    expect(adapter.buildRequest(makeCtx())).toEqual({
      workflow_id: 'wf-upstream-9',
      parameters: { outline: '三章' }
    });
  });

  it('parameters 缺省时归一为空对象', () => {
    const adapter = new CozeWorkflowAdapter(NO_CLIENT);
    expect(adapter.buildRequest(makeCtx({ parameters: undefined as unknown as Record<string, unknown> }))).toEqual({
      workflow_id: 'wf-upstream-9',
      parameters: {}
    });
  });

  it('validateConfig 缺上游标识时给出可读错误', () => {
    const adapter = new CozeWorkflowAdapter(NO_CLIENT);
    expect(adapter.validateConfig({})).toBe('工作流未配置上游 workflow_id，不可运行');
    expect(adapter.validateConfig({ workflow_id: '' })).toBe('工作流未配置上游 workflow_id，不可运行');
    expect(adapter.validateConfig({ workflow_id: 'wf-1' })).toBeNull();
  });

  it('mapError 归一化上游非零码为可读消息', () => {
    const adapter = new CozeWorkflowAdapter(NO_CLIENT);
    expect(adapter.mapError({ code: 10000, msg: '工作流不存在' })).toBe(
      'Coze 工作流运行失败: 10000 工作流不存在'
    );
  });

  it('上游 code!==0 时返回 error 字段', async () => {
    const client = { runWorkflow: vi.fn(async () => ({ code: 10000, msg: '工作流不存在', data: null })) } as unknown as CozeImportClient;
    const adapter = new CozeWorkflowAdapter(client);
    const result = await adapter.run(makeCtx());
    expect(client.runWorkflow).toHaveBeenCalledWith('a-1', 'wf-upstream-9', { outline: '三章' });
    expect(result.error).toBe('Coze 工作流运行失败: 10000 工作流不存在');
    expect(result.data).toBeNull();
  });
});

describe('FlowiseWorkflowAdapter', () => {
  it('buildRequest 按公开预测接口组装（question + overrideConfig）', () => {
    const adapter = new FlowiseWorkflowAdapter({});
    expect(adapter.buildRequest(makeCtx({ parameters: { question: '续写第三章' } }))).toEqual({
      question: '续写第三章',
      history: [],
      overrideConfig: { sessionId: 'task-1', question: '续写第三章' }
    });
  });

  it('validateConfig 缺 chatflow 标识时给出可读错误', () => {
    const adapter = new FlowiseWorkflowAdapter({});
    expect(adapter.validateConfig({ workflow_id: 'chatflow-1' })).toBeNull();
    expect(adapter.validateConfig({})).toBe('Flowise 工作流未配置 chatflow 标识，不可运行');
  });

  it('凭据未到位时抛不可重试的通道未配置错误', async () => {
    const env: FlowiseWorkflowEnv = {};
    const adapter = new FlowiseWorkflowAdapter(env);
    await expect(adapter.run(makeCtx())).rejects.toMatchObject({
      name: 'CollabUpstreamError',
      code: 'COLLAB_CHANNEL_NOT_CONFIGURED',
      retryable: false
    } as Partial<CollabUpstreamError>);
  });

  it('mapError 归一化为可读消息', () => {
    const adapter = new FlowiseWorkflowAdapter({});
    expect(adapter.mapError('Flowise 返回 500')).toBe('Flowise 工作流运行失败: Flowise 返回 500');
  });
});

describe('N8nWorkflowAdapter', () => {
  it('validateConfig 拒绝非法 webhook 标识', () => {
    const adapter = new N8nWorkflowAdapter({});
    expect(adapter.validateConfig({ workflow_id: 'webhook-abc' })).toBeNull();
    expect(adapter.validateConfig({})).toBe('n8n 工作流未配置 webhook 标识，不可运行');
    expect(adapter.validateConfig({ workflow_id: 'webhook/abc' })).toBe('n8n webhook 标识不合法');
  });

  it('buildRequest 直接透传运行参数', () => {
    const adapter = new N8nWorkflowAdapter({});
    expect(adapter.buildRequest(makeCtx())).toEqual({ outline: '三章' });
  });

  it('凭据未到位时抛不可重试的通道未配置错误', async () => {
    const env: N8nWorkflowEnv = {};
    const adapter = new N8nWorkflowAdapter(env);
    await expect(adapter.run(makeCtx({ upstreamId: 'webhook-abc', platformConfig: { workflow_id: 'webhook-abc' } })))
      .rejects.toMatchObject({ name: 'CollabUpstreamError', code: 'COLLAB_CHANNEL_NOT_CONFIGURED' });
  });

  it('mapError 归一化为可读消息', () => {
    const adapter = new N8nWorkflowAdapter({});
    expect(adapter.mapError('n8n 返回 502')).toBe('n8n 工作流运行失败: n8n 返回 502');
  });
});
