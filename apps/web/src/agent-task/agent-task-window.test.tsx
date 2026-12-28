import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentTaskCandidate, AgentTaskEvent, AgentTaskMessage, AgentTaskSession } from '@storyforge/contracts';
import { AgentTaskWindowHost } from './agent-task-window-host';
import {
  appendAgentTaskMessage,
  confirmAgentTaskCandidate,
  createAgentTaskSession,
  generateAgentTaskCandidate,
  getAgentTaskSession,
  subscribeAgentTaskEvents,
  switchAgentTaskChannel,
  updateAgentTaskContext
} from './agent-task-client';
import {
  openAgentTaskWindow,
  resetAgentTaskWindows,
  type OpenAgentTaskWindowInput
} from './agent-task-window-store';

vi.mock('./agent-task-client', () => ({
  createAgentTaskSession: vi.fn(),
  appendAgentTaskMessage: vi.fn(),
  switchAgentTaskChannel: vi.fn(),
  updateAgentTaskContext: vi.fn(),
  getAgentTaskSession: vi.fn(),
  generateAgentTaskCandidate: vi.fn(),
  confirmAgentTaskCandidate: vi.fn(),
  subscribeAgentTaskEvents: vi.fn()
}));

const AUTHOR_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const AGENT_ID = '33333333-3333-4333-8333-333333333333';
const OTHER_AGENT_ID = '44444444-4444-4444-8444-444444444444';
const WORK_ID = '11111111-1111-4111-8111-111111111111';
const CHAPTER_ID = '22222222-2222-4222-8222-222222222222';
const SESSION_ID = '55555555-5555-4555-8555-555555555555';
const NOW = '2026-12-28T08:00:00.000Z';

function makeSession(overrides: Partial<AgentTaskSession> = {}): AgentTaskSession {
  return {
    id: SESSION_ID,
    author_id: AUTHOR_ID,
    work_id: WORK_ID,
    chapter_id: CHAPTER_ID,
    scope: 'chapter',
    entry: 'workbench',
    agent_id: AGENT_ID,
    agent_locked_at: NOW,
    channel: 'platform',
    channel_source: 'default_platform',
    platform_session_ref: {},
    context: { chapter_title: '第一章' },
    status: 'running',
    last_turn_no: 1,
    created_at: NOW,
    updated_at: NOW,
    ...overrides
  };
}

function makeMessage(overrides: Partial<AgentTaskMessage> = {}): AgentTaskMessage {
  return {
    id: crypto.randomUUID(),
    session_id: SESSION_ID,
    turn_no: 1,
    role: 'user',
    content: '请续写下一段',
    status: 'succeeded',
    channel: null,
    agent_id: null,
    model_catalog_id: null,
    error: null,
    metadata: {},
    created_at: NOW,
    updated_at: NOW,
    ...overrides
  };
}

function makeCandidate(overrides: Partial<AgentTaskCandidate> = {}): AgentTaskCandidate {
  return {
    id: crypto.randomUUID(),
    session_id: SESSION_ID,
    source_message_id: crypto.randomUUID(),
    mode: 'convert',
    kind: 'generation',
    scope: 'chapter',
    payload: { content: '候选正文' },
    status: 'pending',
    ai_task_id: null,
    revision_set_id: null,
    submission_ref: null,
    confirmed_by: null,
    confirmed_at: null,
    created_at: NOW,
    updated_at: NOW,
    ...overrides
  };
}

function openWindow(overrides: Partial<OpenAgentTaskWindowInput> = {}): string {
  return openAgentTaskWindow({
    scope: 'chapter',
    entry: 'workbench',
    title: '章节续写 · 第一章',
    workId: WORK_ID,
    chapterId: CHAPTER_ID,
    agentId: AGENT_ID,
    agentName: '续写助手',
    availableAgents: [
      { id: AGENT_ID, name: '续写助手' },
      { id: OTHER_AGENT_ID, name: '润色助手' }
    ],
    context: { chapter_title: '第一章' },
    prefillMessage: '请续写下一段',
    ...overrides
  });
}

beforeEach(() => {
  resetAgentTaskWindows();
  vi.mocked(subscribeAgentTaskEvents).mockReturnValue({ close: vi.fn(), getState: () => 'open' });
});

describe('AgentTaskWindowHost', () => {
  it('打开预填窗口只展示草稿，不自动创建会话', () => {
    render(<AgentTaskWindowHost />);
    act(() => {
      openWindow();
    });

    expect(screen.getByRole('dialog', { name: '章节续写 · 第一章' })).toBeTruthy();
    expect((screen.getByLabelText('输入任务消息') as HTMLTextAreaElement).value).toBe('请续写下一段');
    expect(screen.getByText(/chapter_title/)).toBeTruthy();
    expect(screen.getByRole('button', { name: '开始任务' })).toBeTruthy();
    expect(createAgentTaskSession).not.toHaveBeenCalled();
  });

  it('首次发送创建会话、锁定 Agent 并订阅事件流', async () => {
    const user = userEvent.setup();
    const userMessage = makeMessage();
    const assistantMessage = makeMessage({ role: 'assistant', content: '', status: 'queued', channel: 'platform', agent_id: AGENT_ID });
    vi.mocked(createAgentTaskSession).mockResolvedValue({
      session: makeSession(),
      messages: [userMessage, assistantMessage]
    });

    render(<AgentTaskWindowHost />);
    act(() => {
      openWindow();
    });
    await user.click(screen.getByRole('button', { name: '开始任务' }));

    await waitFor(() =>
      expect(createAgentTaskSession).toHaveBeenCalledWith(
        expect.objectContaining({
          scope: 'chapter',
          entry: 'workbench',
          work_id: WORK_ID,
          chapter_id: CHAPTER_ID,
          agent_id: AGENT_ID,
          channel: 'platform',
          message: '请续写下一段'
        })
      )
    );
    expect(await screen.findByText('首次发送后已锁定')).toBeTruthy();
    expect(screen.queryByRole('combobox', { name: 'Agent' })).toBeNull();
    expect(screen.getByText('生成中…')).toBeTruthy();
    expect((screen.getByLabelText('输入任务消息') as HTMLTextAreaElement).value).toBe('');
    expect(subscribeAgentTaskEvents).toHaveBeenCalledWith(
      SESSION_ID,
      expect.objectContaining({ onEvent: expect.any(Function) })
    );
  });

  it('通道切换：发送前只改草稿，会话建立后调用后端并提示下一轮生效', async () => {
    const user = userEvent.setup();
    const assistantMessage = makeMessage({ role: 'assistant', content: '', status: 'queued', channel: 'platform', agent_id: AGENT_ID });
    vi.mocked(createAgentTaskSession).mockResolvedValue({
      session: makeSession({ channel: 'model', channel_source: 'manual_model' }),
      messages: [makeMessage(), assistantMessage]
    });
    vi.mocked(switchAgentTaskChannel).mockResolvedValue({
      session: makeSession({ channel: 'platform', channel_source: 'manual_platform' })
    });

    render(<AgentTaskWindowHost />);
    act(() => {
      openWindow();
    });

    // 发送前切模型：只改本地草稿
    await user.selectOptions(screen.getByLabelText('通道'), 'model');
    expect(switchAgentTaskChannel).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: '开始任务' }));
    await waitFor(() =>
      expect(createAgentTaskSession).toHaveBeenCalledWith(expect.objectContaining({ channel: 'model' }))
    );

    // 会话建立后再切回平台：调用后端，下一轮生效
    await screen.findByText('下一轮生效');
    await user.selectOptions(screen.getByLabelText('通道'), 'platform');
    await waitFor(() =>
      expect(switchAgentTaskChannel).toHaveBeenCalledWith(SESSION_ID, { channel: 'platform' })
    );
    expect(await screen.findByText(/手动切回平台/)).toBeTruthy();
  });

  it('候选：转换当前输出生成候选并可确认', async () => {
    const user = userEvent.setup();
    const assistant = makeMessage({ role: 'assistant', content: '续写结果', status: 'succeeded', channel: 'platform', agent_id: AGENT_ID });
    vi.mocked(createAgentTaskSession).mockResolvedValue({
      session: makeSession({ status: 'idle' }),
      messages: [makeMessage(), assistant]
    });
    const generated = makeCandidate({ id: 'candidate-1', source_message_id: assistant.id, mode: 'convert' });
    vi.mocked(generateAgentTaskCandidate).mockResolvedValue({ candidate: generated });
    vi.mocked(confirmAgentTaskCandidate).mockResolvedValue({
      candidate: { ...generated, status: 'confirmed', confirmed_by: AUTHOR_ID, confirmed_at: NOW }
    });

    render(<AgentTaskWindowHost />);
    act(() => {
      openWindow();
    });
    await user.click(screen.getByRole('button', { name: '开始任务' }));
    await user.click(await screen.findByRole('button', { name: '转换当前输出' }));

    await waitFor(() =>
      expect(generateAgentTaskCandidate).toHaveBeenCalledWith(SESSION_ID, {
        message_id: assistant.id,
        mode: 'convert'
      })
    );
    expect(await screen.findByText('生成任务候选 · 转换当前输出')).toBeTruthy();
    expect(screen.getByText('待确认')).toBeTruthy();

    await user.click(screen.getByRole('button', { name: '确认候选' }));
    await waitFor(() => expect(confirmAgentTaskCandidate).toHaveBeenCalledWith(SESSION_ID, 'candidate-1'));
    expect(await screen.findByText('已确认')).toBeTruthy();
  });

  it('专用任务 + 模型通道：提示原专用任务未执行并改写确认按钮', async () => {
    const user = userEvent.setup();
    const assistant = makeMessage({ role: 'assistant', content: '模型草案结果', status: 'succeeded', channel: 'model', agent_id: AGENT_ID });
    vi.mocked(createAgentTaskSession).mockResolvedValue({
      session: makeSession({ scope: 'workflow_run', channel: 'model', channel_source: 'manual_model', status: 'idle' }),
      messages: [makeMessage({ content: '帮我运行工作流' }), assistant]
    });
    vi.mocked(generateAgentTaskCandidate).mockResolvedValue({
      candidate: makeCandidate({ source_message_id: assistant.id, kind: 'specialized_draft', scope: 'workflow_run' })
    });

    render(<AgentTaskWindowHost />);
    act(() => {
      openWindow({ scope: 'workflow_run', entry: 'workbench', title: '工作流运行', channel: 'model' });
    });
    expect(screen.getByText(/原专用任务不会执行/)).toBeTruthy();

    await user.click(screen.getByRole('button', { name: '开始任务' }));
    await user.click(await screen.findByRole('button', { name: '转换当前输出' }));

    expect(await screen.findByText(/模型替代草案：确认后仅保存草案/)).toBeTruthy();
    expect(screen.getByRole('button', { name: /保存模型替代草案（原专用任务未执行）/ })).toBeTruthy();
  });

  it('上下文编辑：非法 JSON 报错，合法则保存并随首次发送提交', async () => {
    const user = userEvent.setup();
    vi.mocked(createAgentTaskSession).mockResolvedValue({
      session: makeSession({ status: 'idle' }),
      messages: [makeMessage(), makeMessage({ role: 'assistant', content: 'ok', status: 'succeeded' })]
    });
    const { fireEvent } = await import('@testing-library/react');

    render(<AgentTaskWindowHost />);
    act(() => {
      openWindow();
    });
    await user.click(screen.getByRole('button', { name: '编辑上下文' }));
    const contextField = screen.getByLabelText('任务上下文 JSON');
    fireEvent.change(contextField, { target: { value: '{bad' } });
    await user.click(screen.getByRole('button', { name: '保存上下文' }));
    expect(await screen.findByText(/上下文保存失败/)).toBeTruthy();

    fireEvent.change(contextField, { target: { value: '{"chapter_title":"第二章"}' } });
    await user.click(screen.getByRole('button', { name: '保存上下文' }));
    expect(await screen.findByText(/第二章/)).toBeTruthy();

    await user.click(screen.getByRole('button', { name: '开始任务' }));
    await waitFor(() =>
      expect(createAgentTaskSession).toHaveBeenCalledWith(
        expect.objectContaining({ context: { chapter_title: '第二章' } })
      )
    );
  });

  it('会话已创建后保存上下文调用后端；追加消息复用会话', async () => {
    const user = userEvent.setup();
    vi.mocked(createAgentTaskSession).mockResolvedValue({
      session: makeSession({ status: 'idle' }),
      messages: [makeMessage(), makeMessage({ role: 'assistant', content: '第一轮结果', status: 'succeeded' })]
    });
    vi.mocked(updateAgentTaskContext).mockResolvedValue({
      session: makeSession({ context: { chapter_title: '第三章' } })
    });
    const appendedAssistant = makeMessage({ turn_no: 2, role: 'assistant', content: '', status: 'queued', channel: 'platform', agent_id: AGENT_ID });
    vi.mocked(appendAgentTaskMessage).mockResolvedValue({
      messages: [makeMessage({ turn_no: 2, content: '继续写' }), appendedAssistant]
    });
    const { fireEvent } = await import('@testing-library/react');

    render(<AgentTaskWindowHost />);
    act(() => {
      openWindow();
    });
    await user.click(screen.getByRole('button', { name: '开始任务' }));
    await screen.findByText('第一轮结果');

    await user.click(screen.getByRole('button', { name: '编辑上下文' }));
    fireEvent.change(screen.getByLabelText('任务上下文 JSON'), {
      target: { value: '{"chapter_title":"第三章"}' }
    });
    await user.click(screen.getByRole('button', { name: '保存上下文' }));
    await waitFor(() =>
      expect(updateAgentTaskContext).toHaveBeenCalledWith(SESSION_ID, {
        context: { chapter_title: '第三章' }
      })
    );

    fireEvent.change(screen.getByLabelText('输入任务消息'), { target: { value: '继续写' } });
    await user.click(screen.getByRole('button', { name: '发送' }));
    await waitFor(() => expect(appendAgentTaskMessage).toHaveBeenCalledWith(SESSION_ID, { content: '继续写' }));
    expect(await screen.findByText('继续写')).toBeTruthy();
    expect(createAgentTaskSession).toHaveBeenCalledTimes(1);
  });

  it('最小化、恢复与关闭窗口', async () => {
    const user = userEvent.setup();
    render(<AgentTaskWindowHost />);
    act(() => {
      openWindow();
    });

    await user.click(screen.getByRole('button', { name: '最小化 章节续写 · 第一章' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    await user.click(screen.getByRole('button', { name: '恢复 章节续写 · 第一章' }));
    expect(screen.getByRole('dialog', { name: '章节续写 · 第一章' })).toBeTruthy();

    await user.click(screen.getByRole('button', { name: '关闭 章节续写 · 第一章' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.queryByRole('button', { name: '恢复 章节续写 · 第一章' })).toBeNull();
  });

  it('事件到达时按权威会话快照刷新消息与候选', async () => {
    const user = userEvent.setup();
    const assistantQueued = makeMessage({ role: 'assistant', content: '', status: 'queued', channel: 'platform', agent_id: AGENT_ID });
    vi.mocked(createAgentTaskSession).mockResolvedValue({
      session: makeSession(),
      messages: [makeMessage(), assistantQueued]
    });
    const finished = makeMessage({ id: assistantQueued.id, role: 'assistant', content: '已完成正文', status: 'succeeded', channel: 'platform', agent_id: AGENT_ID });
    const confirmedCandidate = makeCandidate({ status: 'confirmed', confirmed_by: AUTHOR_ID });
    vi.mocked(getAgentTaskSession).mockResolvedValue({
      session: makeSession({ status: 'idle' }),
      messages: [makeMessage(), finished],
      candidates: [confirmedCandidate]
    });

    render(<AgentTaskWindowHost />);
    act(() => {
      openWindow();
    });
    await user.click(screen.getByRole('button', { name: '开始任务' }));
    const options = vi.mocked(subscribeAgentTaskEvents).mock.calls[0]![1];
    const event: AgentTaskEvent = {
      id: crypto.randomUUID(),
      session_id: SESSION_ID,
      seq: 2,
      type: 'message_completed',
      payload: { message_id: finished.id },
      created_at: NOW
    };
    act(() => {
      options.onEvent(event);
    });

    expect(await screen.findByText('已完成正文')).toBeTruthy();
    await waitFor(() => expect(getAgentTaskSession).toHaveBeenCalledWith(SESSION_ID));
    expect(screen.queryByText('生成中…')).toBeNull();
  });
});
