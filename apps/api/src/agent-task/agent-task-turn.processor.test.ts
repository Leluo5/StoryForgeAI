import { describe, expect, it, vi } from 'vitest';
import {
  AGENT_TASK_ERROR_CODES,
  type AgentTaskScope,
  type EffectiveModelResponse
} from '@storyforge/contracts';
import type { AgentTaskSessionEntity } from '../database/agent-task-session.entity';
import type { AgentTaskMessageEntity } from '../database/agent-task-message.entity';
import type { AgentEntity } from '../database/agent.entity';
import { AgentTaskEventService } from './agent-task-event.service';
import { AgentChannelRouter } from './agent-channel.router';
import { AgentPlatformChannel } from './agent-platform.channel';
import { AgentModelChannel } from './agent-model.channel';
import { AgentTaskTurnProcessor } from './agent-task-turn.processor';
import type {
  AgentTaskMessagePatch,
  AgentTaskSessionPatch,
  AgentTaskTurnSnapshot,
  AgentTaskTurnStorePort
} from './agent-task-turn.store';
import type { AuditService } from '../revision/audit.service';

const NOW = new Date('2026-12-28T08:00:00.000Z');
const RESOLUTION: EffectiveModelResponse = {
  model_catalog_id: '00000000-0000-4000-8000-000000000201',
  provider: 'openai',
  model_id: 'gpt-4o-mini',
  connection_type: 'provider',
  source_scope: 'function',
  source_ref: 'agent-1',
  fallback_reasons: []
};

class FakeStore implements AgentTaskTurnStorePort {
  session: AgentTaskSessionEntity;
  agent: AgentEntity;
  messages: AgentTaskMessageEntity[];
  statusLog: Array<{ messageId: string; status: string }> = [];
  sessionPatches: AgentTaskSessionPatch[] = [];

  constructor(input: {
    channel?: 'platform' | 'model';
    channelSource?: string;
    platformSessionRef?: Record<string, unknown>;
    sessionStatus?: string;
    priorMessages?: Array<{
      turn_no: number;
      role: 'user' | 'assistant';
      content: string;
      status?: string;
      channel?: 'platform' | 'model' | null;
    }>;
  } = {}) {
    this.session = {
      id: 'session-1',
      author_id: 'author-1',
      work_id: 'work-1',
      chapter_id: 'chapter-1',
      scope: 'chapter' as AgentTaskScope,
      entry: 'workbench',
      agent_id: 'agent-1',
      agent_locked_at: NOW,
      channel: input.channel ?? 'platform',
      channel_source: input.channelSource ?? 'default_platform',
      platform_session_ref: input.platformSessionRef ?? {},
      context: { chapter_title: '第一章' },
      status: input.sessionStatus ?? 'running',
      last_turn_no: 2,
      created_at: NOW,
      updated_at: NOW
    } as AgentTaskSessionEntity;

    this.agent = {
      id: 'agent-1',
      author_id: 'author-1',
      name: '浮窗 Agent',
      platform: 'coze',
      model_id: 'gpt-4o-mini',
      model_config: { system_prompt: '', temperature: 0.7, max_tokens: 2048 },
      status: 'active',
      is_default: false,
      platform_config: { bot_id: 'bot-1' }
    } as unknown as AgentEntity;

    const messages: AgentTaskMessageEntity[] = [];
    for (const prior of input.priorMessages ?? [
      { turn_no: 1, role: 'user', content: '第一轮用户消息', status: 'succeeded' },
      { turn_no: 1, role: 'assistant', content: '第一轮助手回答', status: 'succeeded', channel: input.channel ?? 'platform' }
    ]) {
      messages.push(makeMessage({
        id: `m-${prior.turn_no}-${prior.role}`,
        turn_no: prior.turn_no,
        role: prior.role,
        content: prior.content,
        status: prior.status ?? 'succeeded',
        channel: prior.channel ?? null
      }));
    }
    // 第 2 轮（当前轮）：user 已成功 + assistant queued
    messages.push(
      makeMessage({
        id: 'm-2-user',
        turn_no: 2,
        role: 'user',
        content: '继续写冲突',
        status: 'succeeded',
        channel: null
      })
    );
    messages.push(
      makeMessage({
        id: 'm-2-assistant',
        turn_no: 2,
        role: 'assistant',
        content: '',
        status: 'queued',
        channel: input.channel ?? 'platform'
      })
    );
    this.messages = messages;
  }

  async loadTurn(): Promise<AgentTaskTurnSnapshot | null> {
    const assistant = this.messages.find(
      (message) => message.turn_no === 2 && message.role === 'assistant'
    )!;
    return {
      session: this.session,
      agent: this.agent,
      assistantMessage: assistant,
      history: this.messages
    };
  }

  async markMessageStatus(
    messageId: string,
    status: AgentTaskMessageEntity['status'],
    patch: AgentTaskMessagePatch = {}
  ): Promise<void> {
    const message = this.messages.find((item) => item.id === messageId);
    if (!message) return;
    message.status = status;
    if (patch.content !== undefined) message.content = patch.content;
    if (patch.channel !== undefined) message.channel = patch.channel;
    if (patch.model_catalog_id !== undefined) message.model_catalog_id = patch.model_catalog_id;
    if (patch.error !== undefined) message.error = patch.error;
    if (patch.metadata !== undefined) message.metadata = patch.metadata;
    this.statusLog.push({ messageId, status });
  }

  async updateSession(_sessionId: string, patch: AgentTaskSessionPatch): Promise<void> {
    Object.assign(this.session, patch);
    this.sessionPatches.push(patch);
  }
}

function makeMessage(partial: {
  id: string;
  turn_no: number;
  role: 'user' | 'assistant';
  content: string;
  status: AgentTaskMessageEntity['status'];
  channel: 'platform' | 'model' | null;
}): AgentTaskMessageEntity {
  return {
    session_id: 'session-1',
    agent_id: partial.role === 'assistant' ? 'agent-1' : null,
    model_catalog_id: null,
    error: null,
    metadata: {},
    created_at: NOW,
    updated_at: NOW,
    ...partial
  } as AgentTaskMessageEntity;
}

function makeHarness(store: FakeStore) {
  const events: Array<{ type: string; payload: Record<string, unknown> }> = [];
  const eventService = {
    append: vi.fn(async (_sessionId: string, type: string, payload: Record<string, unknown>) => {
      events.push({ type, payload });
      return {
        id: `event-${events.length}`,
        session_id: 'session-1',
        seq: events.length,
        type,
        payload,
        created_at: NOW.toISOString()
      };
    })
  } as unknown as AgentTaskEventService;

  const platformInvoke = vi.fn();
  const modelResolve = vi.fn();
  const modelInvoke = vi.fn();
  const auditRecord = vi.fn().mockResolvedValue({});

  const processor = new AgentTaskTurnProcessor(
    store,
    eventService,
    new AgentChannelRouter(),
    { invokeTurn: platformInvoke } as unknown as AgentPlatformChannel,
    { resolveModel: modelResolve, invokeTurn: modelInvoke } as unknown as AgentModelChannel,
    { record: auditRecord } as unknown as AuditService
  );
  return { processor, events, platformInvoke, modelResolve, modelInvoke, auditRecord };
}

const usageLimited = {
  ok: false as const,
  error: {
    code: AGENT_TASK_ERROR_CODES.PLATFORM_USAGE_LIMITED,
    message: '平台返回 429',
    channel: 'platform' as const,
    upstream_status: 429,
    retry_after: 10
  }
};

describe('AgentTaskTurnProcessor（P1-5 轮次状态与事件）', () => {
  it('平台通道成功：状态 queued→running→streaming→succeeded 落库并写事件，保存平台会话标识', async () => {
    const store = new FakeStore();
    const { processor, events, platformInvoke, modelResolve } = makeHarness(store);
    platformInvoke.mockResolvedValue({
      ok: true,
      content: '平台回答',
      model: 'coze',
      latencyMs: 5,
      platformSessionRef: { provider: 'coze', conversation_id: 'conv-1' }
    });

    await processor.processTurn({ sessionId: 'session-1', turnNo: 2 });

    expect(modelResolve).not.toHaveBeenCalled();
    expect(platformInvoke).toHaveBeenCalledWith(
      expect.objectContaining({
        authorId: 'author-1',
        sessionId: 'session-1',
        platformSessionRef: {},
        instruction: '继续写冲突'
      })
    );
    expect(store.statusLog.map((item) => item.status)).toEqual([
      'running',
      'streaming',
      'succeeded'
    ]);
    const assistant = store.messages.find((m) => m.id === 'm-2-assistant')!;
    expect(assistant).toMatchObject({
      content: '平台回答',
      channel: 'platform',
      model_catalog_id: null,
      error: null,
      status: 'succeeded'
    });
    expect(store.session.status).toBe('idle');
    expect(store.session.platform_session_ref).toEqual({
      provider: 'coze',
      conversation_id: 'conv-1'
    });
    expect(events.map((event) => event.type)).toEqual([
      'message_delta',
      'message_delta',
      'message_completed',
      'session_status'
    ]);
    expect(events[0]!.payload).toMatchObject({ status: 'running', turn_no: 2 });
    expect(events[1]!.payload).toMatchObject({ status: 'streaming', turn_no: 2 });
    expect(events[2]!.payload).toMatchObject({
      channel: 'platform',
      model_catalog_id: null,
      turn_no: 2
    });
    expect(events[3]!.payload).toMatchObject({ status: 'idle', turn_no: 2 });
  });

  it('沿用已有平台会话标识的后续轮次不再带入本地摘要', async () => {
    const store = new FakeStore({
      platformSessionRef: { provider: 'coze', conversation_id: 'conv-1' }
    });
    const { processor, platformInvoke } = makeHarness(store);
    platformInvoke.mockResolvedValue({
      ok: true,
      content: '第二轮平台回答',
      model: 'coze',
      latencyMs: 3,
      platformSessionRef: { provider: 'coze', conversation_id: 'conv-1' }
    });

    await processor.processTurn({ sessionId: 'session-1', turnNo: 2 });

    const input = platformInvoke.mock.calls[0]![0];
    expect(input.platformSessionRef).toEqual({ provider: 'coze', conversation_id: 'conv-1' });
    expect(input).not.toHaveProperty('contextSummary');
  });

  it('平台用量限制：当前轮改走模型、固定后续轮次并写回退事件与审计', async () => {
    const store = new FakeStore();
    const { processor, events, platformInvoke, modelResolve, modelInvoke, auditRecord } =
      makeHarness(store);
    platformInvoke.mockResolvedValue(usageLimited);
    modelResolve.mockResolvedValue({ ok: true, resolution: RESOLUTION });
    modelInvoke.mockResolvedValue({
      ok: true,
      content: '模型替代回答',
      modelCatalogId: RESOLUTION.model_catalog_id,
      modelId: 'gpt-4o-mini',
      latencyMs: 7,
      usage: { prompt_tokens: 10, completion_tokens: 5 }
    });

    await processor.processTurn({ sessionId: 'session-1', turnNo: 2 });

    expect(store.session.channel).toBe('model');
    expect(store.session.channel_source).toBe('quota_fallback');
    expect(store.session.status).toBe('idle');
    const assistant = store.messages.find((m) => m.id === 'm-2-assistant')!;
    expect(assistant).toMatchObject({
      content: '模型替代回答',
      channel: 'model',
      model_catalog_id: RESOLUTION.model_catalog_id,
      status: 'succeeded'
    });
    expect(events.map((event) => event.type)).toEqual([
      'message_delta',
      'message_delta',
      'channel_fallback',
      'message_completed',
      'session_status'
    ]);
    expect(events[2]!.payload).toMatchObject({
      from: 'platform',
      to: 'model',
      channel_source: 'quota_fallback',
      reason: { code: 'PLATFORM_USAGE_LIMITED', retry_after: 10, upstream_status: 429 }
    });
    expect(events[3]!.payload).toMatchObject({
      channel: 'model',
      fallback_from: 'platform',
      model_catalog_id: RESOLUTION.model_catalog_id
    });
    // 模型调用发生在回退之后（先平台失败 → 解析模型 → 模型生成）
    expect(modelResolve).toHaveBeenCalledWith('author-1', 'agent-1', 'work-1');
    expect(modelInvoke).toHaveBeenCalledTimes(1);
    expect(modelInvoke.mock.calls[0]![0]).toMatchObject({
      scope: 'chapter',
      currentMessage: '继续写冲突',
      resolution: RESOLUTION
    });
    expect(auditRecord).toHaveBeenCalledWith(
      'author-1',
      'agent_task_channel_fallback',
      'agent_task_session',
      'session-1',
      expect.objectContaining({
        from: 'platform',
        to: 'model',
        channel_source: 'quota_fallback',
        error_code: 'PLATFORM_USAGE_LIMITED'
      }),
      'work-1'
    );
  });

  it('回退后后续轮次固定模型：不再调用平台通道', async () => {
    const store = new FakeStore({ channel: 'model', channelSource: 'quota_fallback' });
    const { processor, platformInvoke, modelResolve, modelInvoke } = makeHarness(store);
    modelResolve.mockResolvedValue({ ok: true, resolution: RESOLUTION });
    modelInvoke.mockResolvedValue({
      ok: true,
      content: '模型回答',
      modelCatalogId: RESOLUTION.model_catalog_id,
      modelId: 'gpt-4o-mini',
      latencyMs: 4
    });

    await processor.processTurn({ sessionId: 'session-1', turnNo: 2 });

    expect(platformInvoke).not.toHaveBeenCalled();
    expect(modelInvoke).toHaveBeenCalledTimes(1);
    expect(store.session.channel).toBe('model');
    expect(store.session.channel_source).toBe('quota_fallback');
    expect(store.session.status).toBe('idle');
  });

  it('非用量限制的平台错误：保持平台通道并失败，不回退模型', async () => {
    const store = new FakeStore();
    const { processor, events, platformInvoke, modelResolve } = makeHarness(store);
    platformInvoke.mockResolvedValue({
      ok: false,
      error: {
        code: AGENT_TASK_ERROR_CODES.PLATFORM_TIMEOUT,
        message: 'Coze 请求超时',
        channel: 'platform'
      }
    });

    await processor.processTurn({ sessionId: 'session-1', turnNo: 2 });

    expect(modelResolve).not.toHaveBeenCalled();
    expect(store.session.channel).toBe('platform');
    expect(store.session.channel_source).toBe('default_platform');
    expect(store.session.status).toBe('failed');
    const assistant = store.messages.find((m) => m.id === 'm-2-assistant')!;
    expect(assistant.status).toBe('failed');
    expect(assistant.error).toMatchObject({ code: 'PLATFORM_TIMEOUT' });
    expect(events.map((event) => event.type)).toEqual([
      'message_delta',
      'message_delta',
      'turn_failed',
      'session_status'
    ]);
    expect(events[2]!.payload).toMatchObject({
      channel: 'platform',
      error: { code: 'PLATFORM_TIMEOUT' }
    });
    expect(events[3]!.payload).toMatchObject({ status: 'failed', turn_no: 2 });
  });

  it('平台用量限制但无可用模型：返回 AGENT_MODEL_FALLBACK_UNAVAILABLE，保持平台通道', async () => {
    const store = new FakeStore();
    const { processor, events, platformInvoke, modelResolve, modelInvoke } = makeHarness(store);
    platformInvoke.mockResolvedValue(usageLimited);
    modelResolve.mockResolvedValue({
      ok: false,
      error: {
        code: AGENT_TASK_ERROR_CODES.MODEL_NOT_CONFIGURED,
        message: '未配置可用模型',
        channel: 'model'
      }
    });

    await processor.processTurn({ sessionId: 'session-1', turnNo: 2 });

    expect(modelInvoke).not.toHaveBeenCalled();
    expect(store.session.channel).toBe('platform');
    expect(store.session.channel_source).toBe('default_platform');
    expect(store.session.status).toBe('failed');
    const assistant = store.messages.find((m) => m.id === 'm-2-assistant')!;
    expect(assistant.error).toMatchObject({
      code: AGENT_TASK_ERROR_CODES.MODEL_FALLBACK_UNAVAILABLE
    });
    expect(events.some((event) => event.type === 'channel_fallback')).toBe(false);
  });

  it('手动模型通道未配置模型：返回 MODEL_NOT_CONFIGURED 且不切回平台', async () => {
    const store = new FakeStore({ channel: 'model', channelSource: 'manual_model' });
    const { processor, platformInvoke, modelResolve, modelInvoke } = makeHarness(store);
    modelResolve.mockResolvedValue({
      ok: false,
      error: {
        code: AGENT_TASK_ERROR_CODES.MODEL_NOT_CONFIGURED,
        message: '未配置可用模型',
        channel: 'model'
      }
    });

    await processor.processTurn({ sessionId: 'session-1', turnNo: 2 });

    expect(platformInvoke).not.toHaveBeenCalled();
    expect(modelInvoke).not.toHaveBeenCalled();
    expect(store.session.channel).toBe('model');
    expect(store.session.channel_source).toBe('manual_model');
    const assistant = store.messages.find((m) => m.id === 'm-2-assistant')!;
    expect(assistant.error).toMatchObject({
      code: AGENT_TASK_ERROR_CODES.MODEL_NOT_CONFIGURED
    });
  });

  it('模型通道自身失败（含回退后失败）：不回退平台，通道保持模型', async () => {
    const store = new FakeStore({ channel: 'model', channelSource: 'manual_model' });
    const { processor, platformInvoke, modelResolve, modelInvoke, events } = makeHarness(store);
    modelResolve.mockResolvedValue({ ok: true, resolution: RESOLUTION });
    modelInvoke.mockResolvedValue({
      ok: false,
      error: {
        code: AGENT_TASK_ERROR_CODES.MODEL_PROVIDER_ERROR,
        message: '模型上游 500',
        channel: 'model',
        upstream_status: 500
      }
    });

    await processor.processTurn({ sessionId: 'session-1', turnNo: 2 });

    expect(platformInvoke).not.toHaveBeenCalled();
    expect(store.session.channel).toBe('model');
    expect(store.session.channel_source).toBe('manual_model');
    expect(store.session.status).toBe('failed');
    const assistant = store.messages.find((m) => m.id === 'm-2-assistant')!;
    expect(assistant).toMatchObject({
      status: 'failed',
      channel: 'model',
      model_catalog_id: RESOLUTION.model_catalog_id,
      error: { code: 'MODEL_PROVIDER_ERROR', upstream_status: 500 }
    });
    expect(events.some((event) => event.type === 'channel_fallback')).toBe(false);
  });

  it('回退后模型失败：会话保持 quota_fallback 模型通道，不再次调用平台', async () => {
    const store = new FakeStore();
    const { processor, platformInvoke, modelResolve, modelInvoke } = makeHarness(store);
    platformInvoke.mockResolvedValue(usageLimited);
    modelResolve.mockResolvedValue({ ok: true, resolution: RESOLUTION });
    modelInvoke.mockResolvedValue({
      ok: false,
      error: {
        code: AGENT_TASK_ERROR_CODES.MODEL_PROVIDER_ERROR,
        message: '模型超时',
        channel: 'model'
      }
    });

    await processor.processTurn({ sessionId: 'session-1', turnNo: 2 });

    expect(platformInvoke).toHaveBeenCalledTimes(1);
    expect(store.session.channel).toBe('model');
    expect(store.session.channel_source).toBe('quota_fallback');
    expect(store.session.status).toBe('failed');
    const assistant = store.messages.find((m) => m.id === 'm-2-assistant')!;
    expect(assistant).toMatchObject({
      status: 'failed',
      channel: 'model',
      model_catalog_id: RESOLUTION.model_catalog_id
    });
  });

  it('回退后手动切回平台：清空旧平台会话标识、带入本地历史摘要，再次限额可再次回退', async () => {
    const store = new FakeStore({
      channel: 'platform',
      channelSource: 'manual_platform',
      platformSessionRef: {},
      priorMessages: [
        { turn_no: 1, role: 'user', content: '第一轮用户消息', status: 'succeeded' },
        {
          turn_no: 1,
          role: 'assistant',
          content: '第一轮模型回答内容',
          status: 'succeeded',
          channel: 'model'
        }
      ]
    });
    const { processor, events, platformInvoke, modelResolve, modelInvoke } = makeHarness(store);
    platformInvoke.mockResolvedValueOnce(usageLimited).mockResolvedValueOnce(usageLimited);
    modelResolve.mockResolvedValue({ ok: true, resolution: RESOLUTION });
    modelInvoke.mockResolvedValue({
      ok: true,
      content: '第二次模型回答',
      modelCatalogId: RESOLUTION.model_catalog_id,
      modelId: 'gpt-4o-mini',
      latencyMs: 2
    });

    await processor.processTurn({ sessionId: 'session-1', turnNo: 2 });

    // 回到平台的新会话：无会话标识 + 本地摘要（不伪造平台历史）
    const platformInput = platformInvoke.mock.calls[0]![0];
    expect(platformInput.platformSessionRef).toEqual({});
    expect(platformInput.contextSummary).toContain('第一轮模型回答内容');
    // 再次遇到限额 → 再次回退模型
    expect(store.session.channel).toBe('model');
    expect(store.session.channel_source).toBe('quota_fallback');
    expect(store.messages.find((m) => m.id === 'm-2-assistant')).toMatchObject({
      status: 'succeeded',
      content: '第二次模型回答',
      channel: 'model'
    });
    expect(events.filter((event) => event.type === 'channel_fallback')).toHaveLength(1);
  });

  it('会话已取消：标记失败为 AGENT_SESSION_CANCELLED 且不调用任何通道', async () => {
    const store = new FakeStore({ sessionStatus: 'cancelled' });
    const { processor, platformInvoke, modelResolve } = makeHarness(store);

    await processor.processTurn({ sessionId: 'session-1', turnNo: 2 });

    expect(platformInvoke).not.toHaveBeenCalled();
    expect(modelResolve).not.toHaveBeenCalled();
    const assistant = store.messages.find((m) => m.id === 'm-2-assistant')!;
    expect(assistant.error).toMatchObject({
      code: AGENT_TASK_ERROR_CODES.SESSION_CANCELLED
    });
    expect(store.session.status).toBe('cancelled');
  });

  it('幂等：已成功/终态的助手消息重复投递直接跳过', async () => {
    const store = new FakeStore();
    const assistant = store.messages.find((m) => m.id === 'm-2-assistant')!;
    assistant.status = 'succeeded';
    const { processor, platformInvoke, modelResolve } = makeHarness(store);

    await processor.processTurn({ sessionId: 'session-1', turnNo: 2 });

    expect(platformInvoke).not.toHaveBeenCalled();
    expect(modelResolve).not.toHaveBeenCalled();
    expect(store.statusLog).toHaveLength(0);
  });
});
