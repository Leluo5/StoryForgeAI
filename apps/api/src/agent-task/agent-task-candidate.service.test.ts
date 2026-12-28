import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  AGENT_TASK_ERROR_CODES,
  type AgentTaskCandidateKind,
  type AgentTaskCandidateMode,
  type AgentTaskScope,
  type EffectiveModelResponse
} from '@storyforge/contracts';
import type { AgentTaskSessionEntity } from '../database/agent-task-session.entity';
import type { AgentTaskMessageEntity } from '../database/agent-task-message.entity';
import type { AgentTaskCandidateEntity } from '../database/agent-task-candidate.entity';
import type { AgentEntity } from '../database/agent.entity';
import { AgentTaskEventService } from './agent-task-event.service';
import { AgentChannelRouter } from './agent-channel.router';
import { AgentPlatformChannel } from './agent-platform.channel';
import { AgentModelChannel } from './agent-model.channel';
import { AgentTaskGenerationAdapters } from './agent-task.generation-adapters';
import { AgentTaskSpecializedBridge } from './agent-task.specialized-bridge';
import { AgentTaskCandidateService } from './agent-task-candidate.service';
import type {
  AgentTaskCandidateStorePort,
  AgentTaskGenerationCarrierPort
} from './agent-task-candidate.types';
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
const ID_1 = '00000000-0000-4000-8000-000000000001';
const ID_2 = '00000000-0000-4000-8000-000000000002';

class FakeStore implements AgentTaskCandidateStorePort {
  session: AgentTaskSessionEntity;
  messages: AgentTaskMessageEntity[];
  agent: AgentEntity;
  candidates = new Map<string, AgentTaskCandidateEntity>();
  sessionPatches: Array<Record<string, unknown>> = [];
  private seq = 0;

  constructor(overrides: { scope?: AgentTaskScope; channel?: 'platform' | 'model'; status?: string } = {}) {
    const scope = overrides.scope ?? 'chapter';
    this.session = {
      id: 'session-1',
      author_id: 'author-1',
      work_id: 'work-1',
      chapter_id: scope === 'chapter' || scope === 'editor' ? 'chapter-1' : null,
      scope,
      entry: 'workbench',
      agent_id: 'agent-1',
      agent_locked_at: NOW,
      channel: overrides.channel ?? 'platform',
      channel_source: overrides.channel === 'model' ? 'manual_model' : 'default_platform',
      platform_session_ref: {},
      context: { chapter_title: '第一章', from: 2, to: 5, kind: 'replace', token: 'secret-token' },
      status: overrides.status ?? 'idle',
      last_turn_no: 1,
      created_at: NOW,
      updated_at: NOW
    } as AgentTaskSessionEntity;
    this.messages = [
      makeMessage({ id: 'user-1', turn_no: 1, role: 'user', content: '写一段开场' }),
      makeMessage({
        id: 'message-1',
        turn_no: 1,
        role: 'assistant',
        content: '助手输出',
        status: 'succeeded',
        channel: overrides.channel ?? 'platform'
      })
    ];
    this.agent = {
      id: 'agent-1',
      author_id: 'author-1',
      name: '浮窗 Agent',
      platform: 'coze',
      platform_config: { bot_id: 'bot-1' },
      model_config: {},
      status: 'active',
      is_default: false
    } as unknown as AgentEntity;
  }

  async loadOwnedSession(authorId: string, sessionId: string) {
    return this.session.id === sessionId && this.session.author_id === authorId ? this.session : null;
  }
  async loadAgent(agentId: string) {
    return this.agent.id === agentId ? this.agent : null;
  }
  async loadMessage(sessionId: string, messageId: string) {
    return this.messages.find((item) => item.session_id === sessionId && item.id === messageId) ?? null;
  }
  async listMessages(sessionId: string) {
    return this.messages
      .filter((item) => item.session_id === sessionId)
      .sort((a, b) => a.turn_no - b.turn_no || (a.role === 'user' ? -1 : 1));
  }
  async createCandidate(input: {
    session_id: string;
    source_message_id: string;
    mode: AgentTaskCandidateMode;
    kind: AgentTaskCandidateKind;
    scope: AgentTaskScope;
    payload: Record<string, unknown>;
  }) {
    this.seq += 1;
    const entity = {
      id: `candidate-${this.seq}`,
      ...input,
      status: 'pending',
      ai_task_id: null,
      revision_set_id: null,
      submission_ref: null,
      confirmed_by: null,
      confirmed_at: null,
      created_at: NOW,
      updated_at: NOW
    } as AgentTaskCandidateEntity;
    this.candidates.set(entity.id, entity);
    return entity;
  }
  async findCandidate(sessionId: string, candidateId: string) {
    const found = this.candidates.get(candidateId);
    return found && found.session_id === sessionId ? found : null;
  }
  async saveCandidate(candidate: AgentTaskCandidateEntity) {
    this.candidates.set(candidate.id, candidate);
    return candidate;
  }
  async updateSession(sessionId: string, patch: Record<string, unknown>) {
    if (sessionId !== this.session.id) return;
    Object.assign(this.session, patch);
    this.sessionPatches.push(patch);
  }
}

function makeMessage(overrides: Partial<AgentTaskMessageEntity>): AgentTaskMessageEntity {
  return {
    id: 'message-1',
    session_id: 'session-1',
    turn_no: 1,
    role: 'assistant',
    content: '助手输出',
    status: 'succeeded',
    channel: 'platform',
    agent_id: 'agent-1',
    model_catalog_id: null,
    error: null,
    metadata: {},
    created_at: NOW,
    updated_at: NOW,
    ...overrides
  } as AgentTaskMessageEntity;
}

function setup(store: FakeStore) {
  const events = { append: vi.fn().mockResolvedValue({}) };
  const platformChannel = { invokeTurn: vi.fn() };
  const modelChannel = {
    resolveModel: vi.fn().mockResolvedValue({ ok: true, resolution: RESOLUTION }),
    invokeTurn: vi.fn().mockResolvedValue({
      ok: true,
      content: '模型重跑输出',
      modelCatalogId: RESOLUTION.model_catalog_id,
      modelId: RESOLUTION.model_id,
      latencyMs: 12
    })
  };
  const carrier: AgentTaskGenerationCarrierPort = {
    write: vi.fn().mockResolvedValue({ revision_set_id: 'revision-set-1' })
  };
  const handlers = {
    createRoleProfileTask: vi.fn().mockResolvedValue({ task: { id: 'ai-task-role' } }),
    runWorkflow: vi.fn().mockResolvedValue({ aiTaskId: 'ai-task-workflow' }),
    generateCharacterMap: vi.fn().mockResolvedValue({ aiTaskId: 'ai-task-map' }),
    createKnowledgeJob: vi.fn().mockResolvedValue({ id: 'job-1' })
  };
  const bridge = new AgentTaskSpecializedBridge(handlers);
  const audit = { record: vi.fn().mockResolvedValue(undefined) };
  const service = new AgentTaskCandidateService(
    store,
    events as unknown as AgentTaskEventService,
    new AgentTaskGenerationAdapters(),
    new AgentChannelRouter(),
    platformChannel as unknown as AgentPlatformChannel,
    modelChannel as unknown as AgentModelChannel,
    carrier,
    bridge,
    audit as unknown as AuditService
  );
  return { service, events, platformChannel, modelChannel, carrier, handlers, audit };
}

async function rejectionCode(
  promise: Promise<unknown>
): Promise<{ status: number | undefined; code: string | undefined }> {
  try {
    await promise;
  } catch (error) {
    const response = (error as { getResponse?: () => unknown }).getResponse?.();
    const status = (error as { getStatus?: () => number }).getStatus?.();
    return { status, code: (response as { code?: string } | undefined)?.code };
  }
  throw new Error('expected rejection');
}

describe('AgentTaskCandidateService 生成候选（P2-1 / P2-2）', () => {
  let store: FakeStore;
  beforeEach(() => {
    store = new FakeStore({ scope: 'chapter' });
  });

  it('convert 生成章节候选：不调用模型，写 candidate_created 事件与审计，payload 不含上下文凭据', async () => {
    const { service, events, platformChannel, modelChannel, audit } = setup(store);
    const result = await service.generateCandidate('author-1', 'session-1', {
      message_id: 'message-1',
      mode: 'convert'
    });
    expect(platformChannel.invokeTurn).not.toHaveBeenCalled();
    expect(modelChannel.invokeTurn).not.toHaveBeenCalled();
    expect(result.candidate).toMatchObject({
      mode: 'convert',
      kind: 'generation',
      scope: 'chapter',
      status: 'pending',
      source_message_id: 'message-1'
    });
    expect(result.candidate.payload).toEqual({
      scope: 'chapter',
      content: '助手输出',
      channel_at_generation: 'platform',
      source_message_id: 'message-1',
      source_turn_no: 1
    });
    expect(JSON.stringify(result.candidate.payload)).not.toContain('secret-token');
    expect(events.append).toHaveBeenCalledWith(
      'session-1',
      'candidate_created',
      expect.objectContaining({ candidate_id: 'candidate-1', kind: 'generation', mode: 'convert' })
    );
    expect(audit.record).toHaveBeenCalledWith(
      'author-1',
      'agent_task_candidate_created',
      'agent_task_candidate',
      'candidate-1',
      expect.objectContaining({ mode: 'convert', kind: 'generation' }),
      'work-1'
    );
  });

  it('专用任务草案校验通过时创建 specialized_draft 候选；非法草案不创建候选并返回 CANDIDATE_INVALID', async () => {
    const roleStore = new FakeStore({ scope: 'role_profile' });
    roleStore.messages[1]!.content = JSON.stringify({
      character_id: ID_1,
      fields: ['identity', 'personality'],
      instruction: '补全角色背景'
    });
    const role = setup(roleStore);
    const ok = await role.service.generateCandidate('author-1', 'session-1', {
      message_id: 'message-1',
      mode: 'convert'
    });
    expect(ok.candidate.kind).toBe('specialized_draft');
    expect(ok.candidate.payload).toMatchObject({
      draft: { character_id: ID_1, instruction: '补全角色背景' },
      channel_at_generation: 'platform',
      not_executed: false
    });
    expect(role.events.append).toHaveBeenCalledWith(
      'session-1',
      'candidate_created',
      expect.objectContaining({ kind: 'specialized_draft', not_executed: false })
    );

    const badStore = new FakeStore({ scope: 'workflow_run' });
    badStore.messages[1]!.content = '不是 JSON';
    const bad = setup(badStore);
    const error = await rejectionCode(
      bad.service.generateCandidate('author-1', 'session-1', { message_id: 'message-1', mode: 'convert' })
    );
    expect(error).toEqual({ status: 400, code: AGENT_TASK_ERROR_CODES.CANDIDATE_INVALID });
    expect(badStore.candidates.size).toBe(0);
    expect(bad.events.append).not.toHaveBeenCalled();
    expect(bad.audit.record).not.toHaveBeenCalled();
  });

  it('会话已取消、来源消息非助手或未完成时拒绝生成', async () => {
    const cancelledStore = new FakeStore({ status: 'cancelled' });
    expect(
      await rejectionCode(
        setup(cancelledStore).service.generateCandidate('author-1', 'session-1', {
          message_id: 'message-1',
          mode: 'convert'
        })
      )
    ).toEqual({ status: 409, code: AGENT_TASK_ERROR_CODES.SESSION_CANCELLED });

    const failedStore = new FakeStore();
    failedStore.messages[1]!.status = 'failed';
    expect(
      await rejectionCode(
        setup(failedStore).service.generateCandidate('author-1', 'session-1', {
          message_id: 'message-1',
          mode: 'convert'
        })
      )
    ).toEqual({ status: 400, code: AGENT_TASK_ERROR_CODES.CANDIDATE_INVALID });

    expect(
      await rejectionCode(
        setup(store).service.generateCandidate('author-1', 'session-1', {
          message_id: 'user-1',
          mode: 'convert'
        })
      )
    ).toEqual({ status: 400, code: AGENT_TASK_ERROR_CODES.CANDIDATE_INVALID });
  });

  it('rerun 按当前平台通道重跑一轮并转换重跑输出，不创建新消息', async () => {
    const { service, platformChannel, modelChannel, events } = setup(store);
    platformChannel.invokeTurn.mockResolvedValue({
      ok: true,
      content: '平台重跑输出',
      model: 'coze',
      latencyMs: 10,
      platformSessionRef: { provider: 'coze', conversation_id: 'conv-1' }
    });
    const result = await service.generateCandidate('author-1', 'session-1', {
      message_id: 'message-1',
      mode: 'rerun'
    });
    expect(platformChannel.invokeTurn).toHaveBeenCalledWith(
      expect.objectContaining({
        sessionId: 'session-1',
        instruction: expect.any(String),
        platformSessionRef: {}
      })
    );
    expect(modelChannel.invokeTurn).not.toHaveBeenCalled();
    expect(result.candidate.mode).toBe('rerun');
    expect(result.candidate.payload).toMatchObject({
      content: '平台重跑输出',
      channel_at_generation: 'platform'
    });
    expect(store.session.platform_session_ref).toEqual({ provider: 'coze', conversation_id: 'conv-1' });
    expect(store.messages).toHaveLength(2);
    expect(events.append).not.toHaveBeenCalledWith('session-1', 'channel_fallback', expect.anything());
  });

  it('rerun 平台限额自动回退模型：更新会话通道、写回退事件，专用草案标注未执行', async () => {
    const specializedStore = new FakeStore({ scope: 'workflow_run' });
    const { service, platformChannel, modelChannel, events, audit } = setup(specializedStore);
    platformChannel.invokeTurn.mockResolvedValue({
      ok: false,
      error: {
        code: AGENT_TASK_ERROR_CODES.PLATFORM_USAGE_LIMITED,
        message: '额度不足',
        channel: 'platform',
        upstream_status: 429,
        retry_after: 30
      }
    });
    modelChannel.invokeTurn.mockResolvedValue({
      ok: true,
      content: JSON.stringify({ workflow_id: ID_2, parameters: {} }),
      modelCatalogId: RESOLUTION.model_catalog_id,
      modelId: RESOLUTION.model_id,
      latencyMs: 12
    });

    const result = await service.generateCandidate('author-1', 'session-1', {
      message_id: 'message-1',
      mode: 'rerun'
    });
    expect(specializedStore.session.channel).toBe('model');
    expect(specializedStore.session.channel_source).toBe('quota_fallback');
    expect(events.append).toHaveBeenCalledWith(
      'session-1',
      'channel_fallback',
      expect.objectContaining({ from: 'platform', to: 'model', channel_source: 'quota_fallback' })
    );
    expect(result.candidate.payload).toMatchObject({
      channel_at_generation: 'model',
      not_executed: true,
      not_executed_code: AGENT_TASK_ERROR_CODES.SPECIALIZED_NOT_EXECUTED
    });
    expect(audit.record).toHaveBeenCalledWith(
      'author-1',
      'agent_task_channel_fallback',
      'agent_task_session',
      'session-1',
      expect.objectContaining({ mode: 'candidate_rerun' }),
      'work-1'
    );
  });

  it('rerun 平台非限额错误或模型失败时返回通道错误，不切换通道', async () => {
    const { service, platformChannel } = setup(store);
    platformChannel.invokeTurn.mockResolvedValue({
      ok: false,
      error: { code: AGENT_TASK_ERROR_CODES.PLATFORM_AUTH_FAILED, message: '鉴权失败', channel: 'platform' }
    });
    const error = await rejectionCode(
      service.generateCandidate('author-1', 'session-1', { message_id: 'message-1', mode: 'rerun' })
    );
    expect(error).toEqual({ status: 502, code: AGENT_TASK_ERROR_CODES.PLATFORM_AUTH_FAILED });
    expect(store.session.channel).toBe('platform');
    expect(store.candidates.size).toBe(0);
  });
});

describe('AgentTaskCandidateService 确认候选（P2-3 / P2-4）', () => {
  it('平台通道专用任务确认：调用既有执行器并写 submission_ref，重复确认幂等', async () => {
    const store = new FakeStore({ scope: 'role_profile' });
    const { service, handlers, events, audit } = setup(store);
    const created = await store.createCandidate({
      session_id: 'session-1',
      source_message_id: 'message-1',
      mode: 'convert',
      kind: 'specialized_draft',
      scope: 'role_profile',
      payload: {
        draft: { character_id: ID_1, fields: ['identity', 'personality'], instruction: '补全' },
        channel_at_generation: 'platform',
        not_executed: false
      }
    });

    const first = await service.confirmCandidate('author-1', 'session-1', created.id);
    expect(handlers.createRoleProfileTask).toHaveBeenCalledTimes(1);
    expect(first.candidate).toMatchObject({
      status: 'confirmed',
      confirmed_by: 'author-1',
      submission_ref: { executor: 'role_profile', ai_task_id: 'ai-task-role' },
      payload: expect.objectContaining({ not_executed: false })
    });
    expect(first.candidate.confirmed_at).not.toBeNull();
    expect(events.append).toHaveBeenCalledWith(
      'session-1',
      'candidate_confirmed',
      expect.objectContaining({
        kind: 'specialized_draft',
        not_executed: false,
        submission_ref: { executor: 'role_profile', ai_task_id: 'ai-task-role' }
      })
    );
    expect(audit.record).toHaveBeenCalledWith(
      'author-1',
      'agent_task_specialized_submitted',
      'agent_task_candidate',
      created.id,
      expect.objectContaining({ scope: 'role_profile' }),
      'work-1'
    );

    const second = await service.confirmCandidate('author-1', 'session-1', created.id);
    expect(second.candidate).toEqual(first.candidate);
    expect(handlers.createRoleProfileTask).toHaveBeenCalledTimes(1);
  });

  it('模型通道（含自动回退）确认专用任务：不调用原执行器，标注原专用任务未执行', async () => {
    const store = new FakeStore({ scope: 'workflow_run', channel: 'model' });
    store.session.channel_source = 'quota_fallback';
    const { service, handlers, events, audit } = setup(store);
    const created = await store.createCandidate({
      session_id: 'session-1',
      source_message_id: 'message-1',
      mode: 'rerun',
      kind: 'specialized_draft',
      scope: 'workflow_run',
      payload: {
        draft: { workflow_id: ID_2, parameters: {} },
        channel_at_generation: 'model',
        not_executed: true,
        not_executed_code: AGENT_TASK_ERROR_CODES.SPECIALIZED_NOT_EXECUTED
      }
    });

    const result = await service.confirmCandidate('author-1', 'session-1', created.id);
    expect(handlers.runWorkflow).not.toHaveBeenCalled();
    expect(result.candidate.status).toBe('confirmed');
    expect(result.candidate.submission_ref).toEqual({
      executed: false,
      code: AGENT_TASK_ERROR_CODES.SPECIALIZED_NOT_EXECUTED
    });
    expect(result.candidate.payload).toMatchObject({
      not_executed: true,
      not_executed_code: AGENT_TASK_ERROR_CODES.SPECIALIZED_NOT_EXECUTED
    });
    expect(events.append).toHaveBeenCalledWith(
      'session-1',
      'candidate_confirmed',
      expect.objectContaining({
        not_executed: true,
        code: AGENT_TASK_ERROR_CODES.SPECIALIZED_NOT_EXECUTED
      })
    );
    expect(audit.record).toHaveBeenCalledWith(
      'author-1',
      'agent_task_specialized_not_executed',
      'agent_task_candidate',
      created.id,
      expect.objectContaining({ code: AGENT_TASK_ERROR_CODES.SPECIALIZED_NOT_EXECUTED }),
      'work-1'
    );

    // 重复确认仍幂等：不调用原执行器
    const again = await service.confirmCandidate('author-1', 'session-1', created.id);
    expect(again.candidate).toEqual(result.candidate);
    expect(handlers.runWorkflow).not.toHaveBeenCalled();
  });

  it('生成任务确认：调用既有载体写入并回填 revision_set_id，重复确认不重复写入', async () => {
    const store = new FakeStore({ scope: 'chapter' });
    const { service, carrier, events, audit } = setup(store);
    const created = await store.createCandidate({
      session_id: 'session-1',
      source_message_id: 'message-1',
      mode: 'convert',
      kind: 'generation',
      scope: 'chapter',
      payload: {
        scope: 'chapter',
        content: '候选正文',
        channel_at_generation: 'platform',
        source_message_id: 'message-1',
        source_turn_no: 1
      }
    });

    const first = await service.confirmCandidate('author-1', 'session-1', created.id);
    expect(carrier.write).toHaveBeenCalledWith(
      expect.objectContaining({ authorId: 'author-1', candidate: expect.objectContaining({ id: created.id }) })
    );
    expect(first.candidate).toMatchObject({
      status: 'confirmed',
      revision_set_id: 'revision-set-1',
      ai_task_id: null
    });
    expect(events.append).toHaveBeenCalledWith(
      'session-1',
      'candidate_confirmed',
      expect.objectContaining({ kind: 'generation', revision_set_id: 'revision-set-1' })
    );
    expect(audit.record).toHaveBeenCalledWith(
      'author-1',
      'agent_task_candidate_confirmed',
      'agent_task_candidate',
      created.id,
      expect.objectContaining({ revision_set_id: 'revision-set-1' }),
      'work-1'
    );

    await service.confirmCandidate('author-1', 'session-1', created.id);
    expect(carrier.write).toHaveBeenCalledTimes(1);
  });

  it('载体写入返回候选非法错误时映射为 400 CANDIDATE_INVALID，候选保持待确认', async () => {
    const store = new FakeStore({ scope: 'chapter' });
    const { service, carrier } = setup(store);
    const { AgentTaskCandidateInvalidError } = await import('./agent-task-candidate.types');
    vi.mocked(carrier.write).mockRejectedValue(new AgentTaskCandidateInvalidError('候选与当前正文无差异'));
    const created = await store.createCandidate({
      session_id: 'session-1',
      source_message_id: 'message-1',
      mode: 'convert',
      kind: 'generation',
      scope: 'chapter',
      payload: {
        scope: 'chapter',
        content: '候选正文',
        channel_at_generation: 'platform',
        source_message_id: 'message-1',
        source_turn_no: 1
      }
    });
    expect(
      await rejectionCode(service.confirmCandidate('author-1', 'session-1', created.id))
    ).toEqual({ status: 400, code: AGENT_TASK_ERROR_CODES.CANDIDATE_INVALID });
    expect(store.candidates.get(created.id)!.status).toBe('pending');
  });

  it('候选不存在返回 404，会话取消或候选失败返回冲突', async () => {
    const store = new FakeStore();
    const { service } = setup(store);
    expect(
      await rejectionCode(service.confirmCandidate('author-1', 'session-1', 'missing'))
    ).toEqual({ status: 404, code: AGENT_TASK_ERROR_CODES.CANDIDATE_INVALID });

    const failed = await store.createCandidate({
      session_id: 'session-1',
      source_message_id: 'message-1',
      mode: 'convert',
      kind: 'generation',
      scope: 'chapter',
      payload: {}
    });
    failed.status = 'failed';
    expect(
      await rejectionCode(service.confirmCandidate('author-1', 'session-1', failed.id))
    ).toEqual({ status: 409, code: AGENT_TASK_ERROR_CODES.CANDIDATE_INVALID });

    store.session.status = 'cancelled';
    expect(
      await rejectionCode(service.confirmCandidate('author-1', 'session-1', failed.id))
    ).toEqual({ status: 409, code: AGENT_TASK_ERROR_CODES.SESSION_CANCELLED });
  });
});
