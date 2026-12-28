import { describe, expect, it } from 'vitest';
import {
  AGENT_TASK_ERROR_CODES,
  AGENT_TASK_PLATFORM_ERROR_CODES,
  AGENT_TASK_MESSAGE_MAX_CHARS,
  agentTaskSessionSchema,
  agentTaskMessageSchema,
  agentTaskCandidateSchema,
  agentTaskEventSchema,
  agentTaskErrorSchema,
  createAgentTaskSessionRequestSchema,
  createAgentTaskSessionResponseSchema,
  appendAgentTaskMessageRequestSchema,
  switchAgentTaskChannelRequestSchema,
  updateAgentTaskContextRequestSchema,
  generateAgentTaskCandidateRequestSchema,
  listAgentTaskSessionsQuerySchema,
  listAgentTaskEventsQuerySchema,
  isAgentTaskSpecializedScope,
  isPlatformUsageLimitedError
} from './agent-task';

const ID = '00000000-0000-4000-8000-000000000001';
const ID2 = '00000000-0000-4000-8000-000000000002';
const ID3 = '00000000-0000-4000-8000-000000000003';
const NOW = '2026-12-28T08:00:00.000Z';

const sessionSample = {
  id: ID,
  author_id: ID2,
  work_id: ID3,
  chapter_id: null,
  scope: 'chapter' as const,
  entry: 'workbench' as const,
  agent_id: ID2,
  agent_locked_at: NOW,
  channel: 'platform' as const,
  channel_source: 'default_platform' as const,
  platform_session_ref: { conversation_id: 'conv-1' },
  context: { chapter_title: '第一章' },
  status: 'idle' as const,
  last_turn_no: 1,
  created_at: NOW,
  updated_at: NOW
};

const messageSample = {
  id: ID,
  session_id: ID2,
  turn_no: 1,
  role: 'assistant' as const,
  content: '已经为你生成了候选',
  status: 'succeeded' as const,
  channel: 'model' as const,
  agent_id: ID3,
  model_catalog_id: null,
  error: null,
  metadata: { candidate_ids: [ID3] },
  created_at: NOW,
  updated_at: NOW
};

const candidateSample = {
  id: ID,
  session_id: ID2,
  source_message_id: ID3,
  mode: 'convert' as const,
  kind: 'generation' as const,
  scope: 'chapter' as const,
  payload: { content: '候选正文' },
  status: 'pending' as const,
  ai_task_id: null,
  revision_set_id: null,
  submission_ref: null,
  confirmed_by: null,
  confirmed_at: null,
  created_at: NOW,
  updated_at: NOW
};

const eventSample = {
  id: ID,
  session_id: ID2,
  seq: 1,
  type: 'session_status' as const,
  payload: { status: 'idle' },
  created_at: NOW
};

describe('agent-task contracts', () => {
  describe('作用域与平台错误辅助', () => {
    it('区分生成任务与专用任务作用域', () => {
      expect(isAgentTaskSpecializedScope('workflow_run')).toBe(true);
      expect(isAgentTaskSpecializedScope('knowledge_job')).toBe(true);
      expect(isAgentTaskSpecializedScope('chapter')).toBe(false);
      expect(isAgentTaskSpecializedScope('editor')).toBe(false);
    });

    it('只有 PLATFORM_USAGE_LIMITED 触发自动回退', () => {
      expect(isPlatformUsageLimitedError(AGENT_TASK_ERROR_CODES.PLATFORM_USAGE_LIMITED)).toBe(true);
      for (const code of AGENT_TASK_PLATFORM_ERROR_CODES) {
        if (code === AGENT_TASK_ERROR_CODES.PLATFORM_USAGE_LIMITED) continue;
        expect(isPlatformUsageLimitedError(code)).toBe(false);
      }
      // 非平台错误同样不得触发回退
      expect(isPlatformUsageLimitedError(AGENT_TASK_ERROR_CODES.MODEL_NOT_CONFIGURED)).toBe(false);
    });
  });

  describe('实体 Schema', () => {
    it('解析会话实体', () => {
      const parsed = agentTaskSessionSchema.parse(sessionSample);
      expect(parsed.scope).toBe('chapter');
      expect(parsed.channel_source).toBe('default_platform');
      expect(parsed.work_id).toBe(ID3);
      expect(parsed.chapter_id).toBeNull();
    });

    it('拒绝非法的 scope 与 channel', () => {
      expect(() => agentTaskSessionSchema.parse({ ...sessionSample, scope: 'unknown' })).toThrow();
      expect(() => agentTaskSessionSchema.parse({ ...sessionSample, channel: 'local' })).toThrow();
      expect(() => agentTaskSessionSchema.parse({ ...sessionSample, channel_source: 'auto' })).toThrow();
    });

    it('解析消息实体与结构化错误', () => {
      const parsed = agentTaskMessageSchema.parse({
        ...messageSample,
        error: { code: AGENT_TASK_ERROR_CODES.PLATFORM_USAGE_LIMITED, message: '平台配额已用尽', channel: 'platform', upstream_status: 429 }
      });
      expect(parsed.error?.code).toBe('PLATFORM_USAGE_LIMITED');
      expect(parsed.error?.upstream_status).toBe(429);
    });

    it('消息错误摘要拒绝缺 code / 超长 message', () => {
      expect(() => agentTaskErrorSchema.parse({ message: '缺少 code' })).toThrow();
      expect(() => agentTaskErrorSchema.parse({ code: 'X', message: 'x'.repeat(501) })).toThrow();
      // 未知字段不透传（strict 未开启但 schema 只取声明字段）
      const parsed = agentTaskErrorSchema.parse({ code: 'X', message: 'ok', token: 'secret' });
      expect('token' in parsed).toBe(false);
    });

    it('解析候选实体（含确认人追溯）', () => {
      const parsed = agentTaskCandidateSchema.parse({ ...candidateSample, confirmed_by: ID2, confirmed_at: NOW, status: 'confirmed' });
      expect(parsed.confirmed_by).toBe(ID2);
      expect(parsed.status).toBe('confirmed');
    });

    it('解析事件实体并拒绝非正序号', () => {
      expect(agentTaskEventSchema.parse(eventSample).seq).toBe(1);
      expect(() => agentTaskEventSchema.parse({ ...eventSample, seq: 0 })).toThrow();
      expect(() => agentTaskEventSchema.parse({ ...eventSample, type: 'unknown' })).toThrow();
    });
  });

  describe('请求与响应 Schema', () => {
    it('创建会话请求补全默认 context 与 platform 通道', () => {
      const parsed = createAgentTaskSessionRequestSchema.parse({
        scope: 'chapter',
        entry: 'editor',
        work_id: ID3,
        agent_id: ID2,
        message: '请续写下一段'
      });
      expect(parsed.context).toEqual({});
      expect(parsed.channel).toBe('platform');
      expect(parsed.chapter_id).toBeUndefined();
    });

    it('创建会话请求拒绝空白消息、超长消息与未知字段', () => {
      const base = { scope: 'chapter', entry: 'editor', agent_id: ID2 };
      expect(() => createAgentTaskSessionRequestSchema.parse({ ...base, message: '   ' })).toThrow();
      expect(() =>
        createAgentTaskSessionRequestSchema.parse({ ...base, message: 'x'.repeat(AGENT_TASK_MESSAGE_MAX_CHARS + 1) })
      ).toThrow();
      expect(() => createAgentTaskSessionRequestSchema.parse({ ...base, message: 'ok', extra: 1 })).toThrow();
    });

    it('创建会话响应包含会话与消息数组', () => {
      const parsed = createAgentTaskSessionResponseSchema.parse({ session: sessionSample, messages: [messageSample] });
      expect(parsed.messages).toHaveLength(1);
    });

    it('追加消息、切换通道、更新上下文请求校验', () => {
      expect(appendAgentTaskMessageRequestSchema.parse({ content: '继续' }).content).toBe('继续');
      expect(() => appendAgentTaskMessageRequestSchema.parse({ content: '  ' })).toThrow();
      expect(switchAgentTaskChannelRequestSchema.parse({ channel: 'model' }).channel).toBe('model');
      expect(() => switchAgentTaskChannelRequestSchema.parse({ channel: 'platform', extra: true })).toThrow();
      expect(updateAgentTaskContextRequestSchema.parse({ context: { selection: 'x' } }).context).toEqual({ selection: 'x' });
      expect(() => updateAgentTaskContextRequestSchema.parse({})).toThrow();
    });

    it('生成候选请求要求 message_id 与 mode', () => {
      expect(generateAgentTaskCandidateRequestSchema.parse({ message_id: ID, mode: 'rerun' }).mode).toBe('rerun');
      expect(() => generateAgentTaskCandidateRequestSchema.parse({ message_id: ID })).toThrow();
      expect(() => generateAgentTaskCandidateRequestSchema.parse({ message_id: 'not-uuid', mode: 'convert' })).toThrow();
    });

    it('列表查询支持字符串分页与 after 游标转换', () => {
      const query = listAgentTaskSessionsQuerySchema.parse({ work_id: ID3, page: '2', page_size: '20', scope: 'plot' });
      expect(query.page).toBe(2);
      expect(query.page_size).toBe(20);
      expect(query.scope).toBe('plot');
      expect(listAgentTaskEventsQuerySchema.parse({ after: '5' }).after).toBe(5);
      expect(listAgentTaskEventsQuerySchema.parse({}).after).toBeUndefined();
      expect(() => listAgentTaskEventsQuerySchema.parse({ after: '-1' })).toThrow();
    });
  });
});
