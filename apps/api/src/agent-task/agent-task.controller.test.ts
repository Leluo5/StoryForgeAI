import { NotFoundException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import {
  AGENT_TASK_ERROR_CODES,
  type AgentTaskEvent,
  type CreateAgentTaskSessionRequest
} from '@storyforge/contracts';
import { AgentTaskController } from './agent-task.controller';
import { serializeAgentTaskEvent } from './agent-task-events.sse';
import type { AgentTaskSessionService } from './agent-task-session.service';
import type { AgentTaskCandidateService } from './agent-task-candidate.service';
import type { AgentTaskEventsSseService } from './agent-task-events.sse';
import type { RuntimeFlagsService } from '../runtime-flags/runtime-flags.service';
import type { AuthenticatedRequest } from '../common/http';

const AUTHOR_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const SESSION_ID = '55555555-5555-4555-8555-555555555555';
const CANDIDATE_ID = '66666666-6666-4666-8666-666666666666';
const WORK_ID = '11111111-1111-4111-8111-111111111111';
const CHAPTER_ID = '22222222-2222-4222-8222-222222222222';
const AGENT_ID = '33333333-3333-4333-8333-333333333333';
const NOW = '2026-12-28T08:00:00.000Z';

function makeRequest(headers: Record<string, string> = {}): AuthenticatedRequest {
  return {
    author: { id: AUTHOR_ID },
    requestId: 'req-1',
    headers
  } as unknown as AuthenticatedRequest;
}

function createHarness(enabled: boolean) {
  const sessions = {
    createSession: vi.fn().mockResolvedValue({ session: {}, messages: [] }),
    appendMessage: vi.fn().mockResolvedValue({ messages: [] }),
    switchChannel: vi.fn().mockResolvedValue({ session: {} }),
    updateContext: vi.fn().mockResolvedValue({ session: {} }),
    listSessions: vi.fn().mockResolvedValue({ sessions: [], total: 0, page: 1, page_size: 20 }),
    getSession: vi.fn().mockResolvedValue({ session: {}, messages: [], candidates: [] })
  };
  const candidates = {
    generateCandidate: vi.fn().mockResolvedValue({ candidate: {} }),
    confirmCandidate: vi.fn().mockResolvedValue({ candidate: {} })
  };
  const eventsSse = { handleEvents: vi.fn().mockResolvedValue(undefined) };
  const runtimeFlags = { isEnabled: vi.fn().mockResolvedValue(enabled) };
  const controller = new AgentTaskController(
    sessions as unknown as AgentTaskSessionService,
    candidates as unknown as AgentTaskCandidateService,
    eventsSse as unknown as AgentTaskEventsSseService,
    runtimeFlags as unknown as RuntimeFlagsService
  );
  return { controller, sessions, candidates, eventsSse, runtimeFlags };
}

const createInput: CreateAgentTaskSessionRequest = {
  scope: 'chapter',
  entry: 'workbench',
  work_id: WORK_ID,
  chapter_id: CHAPTER_ID,
  agent_id: AGENT_ID,
  context: {},
  channel: 'platform',
  message: '请续写下一段'
};

describe('AgentTaskController · AGENT_TASK_WINDOW 门禁（P4-1）', () => {
  it('关闭态：写接口拒绝并返回 AGENT_TASK_WINDOW_DISABLED，旧记录读接口仍可用', async () => {
    const { controller, sessions, runtimeFlags } = createHarness(false);
    const request = makeRequest();

    await expect(controller.createSession(request, createInput)).rejects.toMatchObject({
      response: expect.objectContaining({ code: AGENT_TASK_ERROR_CODES.TASK_WINDOW_DISABLED })
    });
    expect(sessions.createSession).not.toHaveBeenCalled();
    expect(runtimeFlags.isEnabled).toHaveBeenCalledWith('AGENT_TASK_WINDOW', { authorId: AUTHOR_ID });

    const list = await controller.listSessions(request, { work_id: WORK_ID });
    expect(list.data).toEqual({ sessions: [], total: 0, page: 1, page_size: 20 });
    const detail = await controller.getSession(request, SESSION_ID);
    expect(detail.data).toEqual({ session: {}, messages: [], candidates: [] });
    await expect(controller.appendMessage(request, SESSION_ID, { content: '继续' })).rejects.toBeInstanceOf(NotFoundException);
    await expect(controller.switchChannel(request, SESSION_ID, { channel: 'model' })).rejects.toBeInstanceOf(NotFoundException);
    await expect(controller.updateContext(request, SESSION_ID, { context: {} })).rejects.toBeInstanceOf(NotFoundException);
    await expect(
      controller.generateCandidate(request, SESSION_ID, { message_id: CANDIDATE_ID, mode: 'convert' })
    ).rejects.toBeInstanceOf(NotFoundException);
    await expect(controller.confirmCandidate(request, SESSION_ID, CANDIDATE_ID)).rejects.toBeInstanceOf(NotFoundException);
    expect(sessions.appendMessage).not.toHaveBeenCalled();
  });

  it('开启态：会话创建/追加消息/候选生成与确认均透传服务并返回统一信封', async () => {
    const { controller, sessions, candidates, runtimeFlags } = createHarness(true);
    const request = makeRequest();

    const created = await controller.createSession(request, createInput);
    expect(created).toEqual({ data: { session: {}, messages: [] }, request_id: 'req-1' });
    expect(sessions.createSession).toHaveBeenCalledWith(AUTHOR_ID, createInput);

    await controller.appendMessage(request, SESSION_ID, { content: '继续' });
    expect(sessions.appendMessage).toHaveBeenCalledWith(AUTHOR_ID, SESSION_ID, { content: '继续' });

    await controller.generateCandidate(request, SESSION_ID, { message_id: CANDIDATE_ID, mode: 'rerun' });
    expect(candidates.generateCandidate).toHaveBeenCalledWith(AUTHOR_ID, SESSION_ID, {
      message_id: CANDIDATE_ID,
      mode: 'rerun'
    });

    await controller.confirmCandidate(request, SESSION_ID, CANDIDATE_ID);
    expect(candidates.confirmCandidate).toHaveBeenCalledWith(AUTHOR_ID, SESSION_ID, CANDIDATE_ID);
    expect(runtimeFlags.isEnabled).toHaveBeenCalled();
  });

  it('事件流：取 after 与 Last-Event-ID 的较大游标，支持断线续传', async () => {
    const { controller, eventsSse } = createHarness(false);
    const request = makeRequest({ 'last-event-id': '7' });
    const response = {} as never;

    await controller.streamEvents(request, SESSION_ID, { after: 3 }, response);
    expect(eventsSse.handleEvents).toHaveBeenCalledWith(
      expect.objectContaining({ authorId: AUTHOR_ID, sessionId: SESSION_ID, after: 7 })
    );
  });

  it('SSE 帧序列化带 event 类型、seq 游标与事件 JSON', () => {
    const event: AgentTaskEvent = {
      id: '77777777-7777-4777-8777-777777777777',
      session_id: SESSION_ID,
      seq: 2,
      type: 'message_completed',
      payload: { message_id: CANDIDATE_ID },
      created_at: NOW
    };
    const frame = serializeAgentTaskEvent(event);
    expect(frame).toBe(`event: message_completed\nid: 2\ndata: ${JSON.stringify(event)}\n\n`);
  });
});
