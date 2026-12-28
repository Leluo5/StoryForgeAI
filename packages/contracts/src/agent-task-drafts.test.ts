import { describe, expect, it } from 'vitest';
import {
  agentCharacterMapDraftSchema,
  agentKnowledgeJobDraftSchema,
  agentRoleProfileDraftSchema,
  agentWorkflowRunDraftSchema,
  generationCandidatePayloadSchema,
  getSpecializedDraftSchema,
  specializedDraftCandidatePayloadSchema,
  AGENT_TASK_ERROR_CODES
} from './agent-task';

const ID_1 = '00000000-0000-4000-8000-000000000001';
const ID_2 = '00000000-0000-4000-8000-000000000002';
const ID_3 = '00000000-0000-4000-8000-000000000003';

describe('Agent 任务浮窗 P2 草案 Schema', () => {
  it('role_profile 草案：合法字段通过，非法字段/指令为空被拒', () => {
    const base = {
      character_id: ID_1,
      fields: ['identity', 'personality'],
      instruction: '补全角色背景'
    };
    expect(agentRoleProfileDraftSchema.safeParse(base).success).toBe(true);
    expect(agentRoleProfileDraftSchema.safeParse({ ...base, fields: ['identity'] }).success).toBe(false);
    expect(agentRoleProfileDraftSchema.safeParse({ ...base, instruction: '  ' }).success).toBe(false);
    expect(agentRoleProfileDraftSchema.safeParse({ ...base, extra: true }).success).toBe(false);
  });

  it('workflow_run 草案：workflow_id 必填，parameters 默认对象', () => {
    const parsed = agentWorkflowRunDraftSchema.safeParse({ workflow_id: ID_1 });
    expect(parsed.success).toBe(true);
    if (parsed.success) expect(parsed.data.parameters).toEqual({});
    expect(agentWorkflowRunDraftSchema.safeParse({ workflow_id: 'bad' }).success).toBe(false);
    expect(agentWorkflowRunDraftSchema.safeParse({ workflow_id: ID_1, extra: 1 }).success).toBe(false);
  });

  it('character_map 草案：work_id 可缺省（确认时回落会话 work_id），非法角色 id 被拒', () => {
    expect(agentCharacterMapDraftSchema.safeParse({}).success).toBe(true);
    expect(
      agentCharacterMapDraftSchema.safeParse({
        work_id: ID_1,
        character_ids: [ID_2, ID_3],
        instruction: '只建主要角色关系',
        parameters: {}
      }).success
    ).toBe(true);
    expect(agentCharacterMapDraftSchema.safeParse({ character_ids: ['bad'] }).success).toBe(false);
  });

  it('knowledge_job 草案：作品级必须带 work_id，全局级可省略', () => {
    expect(
      agentKnowledgeJobDraftSchema.safeParse({ job_kind: 'tag_suggest', library_scope: 'global' }).success
    ).toBe(true);
    expect(
      agentKnowledgeJobDraftSchema.safeParse({ job_kind: 'tag_suggest', library_scope: 'work' }).success
    ).toBe(false);
    expect(
      agentKnowledgeJobDraftSchema.safeParse({
        job_kind: 'tag_suggest',
        library_scope: 'work',
        work_id: ID_1,
        entry_ids: [ID_2]
      }).success
    ).toBe(true);
    expect(agentKnowledgeJobDraftSchema.safeParse({ job_kind: '' }).success).toBe(false);
  });

  it('按 scope 解析草案 Schema：四类专用任务均有映射，生成任务返回 null', () => {
    expect(getSpecializedDraftSchema('role_profile')).toBe(agentRoleProfileDraftSchema);
    expect(getSpecializedDraftSchema('workflow_run')).toBe(agentWorkflowRunDraftSchema);
    expect(getSpecializedDraftSchema('character_map')).toBe(agentCharacterMapDraftSchema);
    expect(getSpecializedDraftSchema('knowledge_job')).toBe(agentKnowledgeJobDraftSchema);
    expect(getSpecializedDraftSchema('chapter')).toBeNull();
  });

  it('生成候选载荷与专用任务候选载荷形状校验', () => {
    expect(
      generationCandidatePayloadSchema.safeParse({
        scope: 'chapter',
        content: '正文输出',
        channel_at_generation: 'platform',
        source_message_id: ID_1,
        source_turn_no: 1
      }).success
    ).toBe(true);
    expect(
      generationCandidatePayloadSchema.safeParse({
        scope: 'editor',
        content: '   ',
        channel_at_generation: 'platform',
        source_message_id: ID_1,
        source_turn_no: 1
      }).success
    ).toBe(false);
    expect(
      specializedDraftCandidatePayloadSchema.safeParse({
        draft: { workflow_id: ID_1 },
        channel_at_generation: 'model',
        not_executed: true,
        not_executed_code: AGENT_TASK_ERROR_CODES.SPECIALIZED_NOT_EXECUTED
      }).success
    ).toBe(true);
    expect(
      specializedDraftCandidatePayloadSchema.safeParse({
        draft: {},
        channel_at_generation: 'model',
        not_executed: true,
        not_executed_code: 'WRONG_CODE'
      }).success
    ).toBe(false);
  });
});
