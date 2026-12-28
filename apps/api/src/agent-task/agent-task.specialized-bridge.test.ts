import { describe, expect, it, vi } from 'vitest';
import type { AgentTaskSessionEntity } from '../database/agent-task-session.entity';
import {
  AgentTaskSpecializedBridge,
  extractDraftJson,
  validateSpecializedDraft,
  type AgentTaskSpecializedExecutorHandlers
} from './agent-task.specialized-bridge';
import { AgentTaskCandidateInvalidError } from './agent-task-candidate.types';

const NOW = new Date('2026-12-28T08:00:00.000Z');
const ID_1 = '00000000-0000-4000-8000-000000000001';
const ID_2 = '00000000-0000-4000-8000-000000000002';
const ID_3 = '00000000-0000-4000-8000-000000000003';

function makeSession(overrides: Partial<AgentTaskSessionEntity> = {}): AgentTaskSessionEntity {
  return {
    id: 'session-1',
    author_id: 'author-1',
    work_id: 'work-1',
    chapter_id: null,
    scope: 'role_profile',
    entry: 'workbench',
    agent_id: 'agent-1',
    agent_locked_at: NOW,
    channel: 'platform',
    channel_source: 'default_platform',
    platform_session_ref: {},
    context: {},
    status: 'idle',
    last_turn_no: 1,
    created_at: NOW,
    updated_at: NOW,
    ...overrides
  } as AgentTaskSessionEntity;
}

function makeHandlers() {
  return {
    createRoleProfileTask: vi.fn().mockResolvedValue({ task: { id: 'ai-task-role' } }),
    runWorkflow: vi.fn().mockResolvedValue({ aiTaskId: 'ai-task-workflow', created: true }),
    generateCharacterMap: vi.fn().mockResolvedValue({ aiTaskId: 'ai-task-map' }),
    createKnowledgeJob: vi.fn().mockResolvedValue({ id: 'job-1' })
  } satisfies AgentTaskSpecializedExecutorHandlers;
}

describe('专用任务草案解析与校验（P2-2）', () => {
  it('提取纯 JSON、```json 代码块与正文包裹的 JSON', () => {
    expect(extractDraftJson('{"a":1}')).toEqual({ a: 1 });
    expect(extractDraftJson('```json\n{"a":2}\n```')).toEqual({ a: 2 });
    expect(extractDraftJson('草案如下：{"a":3} 请确认')).toEqual({ a: 3 });
  });

  it('非法 JSON 或字段不合法时抛出 AgentTaskCandidateInvalidError', () => {
    expect(() => extractDraftJson('not json')).toThrow(AgentTaskCandidateInvalidError);
    expect(() =>
      validateSpecializedDraft('role_profile', JSON.stringify({ character_id: 'bad', fields: [] }))
    ).toThrow(AgentTaskCandidateInvalidError);
    expect(() =>
      validateSpecializedDraft('knowledge_job', JSON.stringify({ job_kind: 'tag_suggest', library_scope: 'work' }))
    ).toThrow(AgentTaskCandidateInvalidError);
  });

  it('合法草案返回校验后的对象（未知字段被 strict 拒绝）', () => {
    expect(
      validateSpecializedDraft(
        'workflow_run',
        JSON.stringify({ workflow_id: ID_1, parameters: { theme: '悬疑' } })
      )
    ).toEqual({ workflow_id: ID_1, parameters: { theme: '悬疑' } });
    expect(() =>
      validateSpecializedDraft(
        'workflow_run',
        JSON.stringify({ workflow_id: ID_1, token: 'secret' })
      )
    ).toThrow(AgentTaskCandidateInvalidError);
  });
});

describe('AgentTaskSpecializedBridge（P2-3）', () => {
  it('role_profile：调用既有角色资料执行器并写入幂等键，返回 AI 任务引用', async () => {
    const handlers = makeHandlers();
    const bridge = new AgentTaskSpecializedBridge(handlers);
    const ref = await bridge.execute({
      authorId: 'author-1',
      session: makeSession(),
      candidateId: 'candidate-1',
      scope: 'role_profile',
      draft: { character_id: ID_1, fields: ['identity', 'personality'], instruction: '补全背景' }
    });
    expect(handlers.createRoleProfileTask).toHaveBeenCalledWith('author-1', 'work-1', {
      character_id: ID_1,
      fields: ['identity', 'personality'],
      instruction: '补全背景',
      idempotencyKey: 'agent-task-candidate:candidate-1'
    });
    expect(ref).toEqual({ executor: 'role_profile', ai_task_id: 'ai-task-role' });
  });

  it('workflow_run：透传参数与草案幂等键', async () => {
    const handlers = makeHandlers();
    const bridge = new AgentTaskSpecializedBridge(handlers);
    const ref = await bridge.execute({
      authorId: 'author-1',
      session: makeSession({ scope: 'workflow_run' }),
      candidateId: 'candidate-1',
      scope: 'workflow_run',
      draft: { workflow_id: ID_1, parameters: { a: 1 }, idempotency_key: 'draft-key' }
    });
    expect(handlers.runWorkflow).toHaveBeenCalledWith('author-1', ID_1, {
      parameters: { a: 1 },
      idempotencyKey: 'draft-key'
    });
    expect(ref).toEqual({ executor: 'workflow_run', ai_task_id: 'ai-task-workflow' });
  });

  it('character_map：草案 work_id 优先，缺失回落会话 work_id', async () => {
    const handlers = makeHandlers();
    const bridge = new AgentTaskSpecializedBridge(handlers);
    const ref = await bridge.execute({
      authorId: 'author-1',
      session: makeSession({ scope: 'character_map', work_id: 'work-session' }),
      candidateId: 'candidate-1',
      scope: 'character_map',
      draft: { character_ids: [ID_2] }
    });
    expect(handlers.generateCharacterMap).toHaveBeenCalledWith('author-1', 'work-session');
    expect(ref).toMatchObject({ executor: 'character_map', ai_task_id: 'ai-task-map', work_id: 'work-session' });

    const sessionWithoutWork = makeSession({ scope: 'character_map', work_id: null });
    await expect(
      bridge.execute({
        authorId: 'author-1',
        session: sessionWithoutWork,
        candidateId: 'candidate-1',
        scope: 'character_map',
        draft: {}
      })
    ).rejects.toBeInstanceOf(AgentTaskCandidateInvalidError);
    expect(handlers.generateCharacterMap).toHaveBeenCalledTimes(1);
  });

  it('knowledge_job：透传 Job 类型、范围、条目与指令，返回 Job ID', async () => {
    const handlers = makeHandlers();
    const bridge = new AgentTaskSpecializedBridge(handlers);
    const ref = await bridge.execute({
      authorId: 'author-1',
      session: makeSession({ scope: 'knowledge_job' }),
      candidateId: 'candidate-1',
      scope: 'knowledge_job',
      draft: {
        job_kind: 'tag_suggest',
        library_scope: 'work',
        work_id: ID_1,
        entry_ids: [ID_2, ID_3],
        instruction: '补齐人物标签'
      }
    });
    expect(handlers.createKnowledgeJob).toHaveBeenCalledWith({
      ownerId: 'author-1',
      scope: 'work',
      workId: ID_1,
      entryId: null,
      agentId: 'agent-1',
      kind: 'tag_suggest',
      input: { entry_ids: [ID_2, ID_3], instruction: '补齐人物标签' },
      idempotencyKey: 'agent-task-candidate:candidate-1',
      createdBy: 'author-1'
    });
    expect(ref).toEqual({ executor: 'knowledge_job', job_id: 'job-1' });
  });

  it('草案字段非法时不调用执行器', async () => {
    const handlers = makeHandlers();
    const bridge = new AgentTaskSpecializedBridge(handlers);
    await expect(
      bridge.execute({
        authorId: 'author-1',
        session: makeSession(),
        candidateId: 'candidate-1',
        scope: 'role_profile',
        draft: { character_id: 'bad', fields: ['identity'], instruction: '' }
      })
    ).rejects.toBeInstanceOf(AgentTaskCandidateInvalidError);
    expect(handlers.createRoleProfileTask).not.toHaveBeenCalled();
  });
});
