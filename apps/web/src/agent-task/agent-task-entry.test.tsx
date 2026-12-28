import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentTaskCandidate, AgentTaskMessage, AgentTaskSession } from '@storyforge/contracts';
import { setServerFeatureFlagSnapshot } from '../editor/feature-flags';
import { listAgents } from '../agent/agent-client';
import { listAiTasks } from '../ai/ai-client';
import {
  appendAgentTaskMessage,
  createAgentTaskSession,
  getAgentTaskSession,
  listAgentTaskSessions
} from './agent-task-client';
import { launchAgentTaskEntry } from './agent-task-entry-adapter';
import { AgentTaskEntrySwitch } from './agent-task-entry-switch';
import { AgentTaskRecords } from './agent-task-records';
import { getAgentTaskWindowsSnapshot, resetAgentTaskWindows } from './agent-task-window-store';

vi.mock('../agent/agent-client', () => ({ listAgents: vi.fn() }));
vi.mock('../ai/ai-client', () => ({ listAiTasks: vi.fn() }));
vi.mock('../ai/ai-task-panel', () => ({ AiTaskPanel: () => <div>旧 AI 面板占位</div> }));
vi.mock('./agent-task-client', () => ({
  createAgentTaskSession: vi.fn(),
  appendAgentTaskMessage: vi.fn(),
  switchAgentTaskChannel: vi.fn(),
  updateAgentTaskContext: vi.fn(),
  getAgentTaskSession: vi.fn(),
  generateAgentTaskCandidate: vi.fn(),
  confirmAgentTaskCandidate: vi.fn(),
  listAgentTaskSessions: vi.fn(),
  subscribeAgentTaskEvents: vi.fn()
}));

const AUTHOR_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const AGENT_ID = '33333333-3333-4333-8333-333333333333';
const OTHER_AGENT_ID = '44444444-4444-4444-8444-444444444444';
const WORK_ID = '11111111-1111-4111-8111-111111111111';
const CHAPTER_ID = '22222222-2222-4222-8222-222222222222';
const SESSION_ID = '55555555-5555-4555-8555-555555555555';
const MESSAGE_ID = '77777777-7777-4777-8777-777777777777';
const NOW = '2026-12-28T08:00:00.000Z';

const AGENTS = [
  { id: AGENT_ID, name: '默认助手', status: 'active', is_default: false },
  { id: OTHER_AGENT_ID, name: '默认 Agent', status: 'active', is_default: true }
] as never;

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
    status: 'idle',
    last_turn_no: 2,
    created_at: NOW,
    updated_at: NOW,
    ...overrides
  };
}

function makeMessage(overrides: Partial<AgentTaskMessage> = {}): AgentTaskMessage {
  return {
    id: MESSAGE_ID,
    session_id: SESSION_ID,
    turn_no: 1,
    role: 'assistant',
    content: '已生成的正文',
    status: 'succeeded',
    channel: 'platform',
    agent_id: AGENT_ID,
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
    id: '88888888-8888-4888-8888-888888888888',
    session_id: SESSION_ID,
    source_message_id: MESSAGE_ID,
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

function setWindowFlag(enabled: boolean): void {
  setServerFeatureFlagSnapshot({ 'agent.taskWindow': enabled });
}

beforeEach(() => {
  resetAgentTaskWindows();
  vi.clearAllMocks();
  vi.mocked(listAgents).mockResolvedValue({ agents: AGENTS });
  vi.mocked(listAgentTaskSessions).mockResolvedValue({ sessions: [], total: 0, page: 1, page_size: 20 });
  vi.mocked(listAiTasks).mockResolvedValue({ tasks: [], total: 0, page: 1, page_size: 20 });
});

afterEach(() => {
  setServerFeatureFlagSnapshot(null);
  resetAgentTaskWindows();
});

describe('P3-4 入口适配器 · 开关二选一', () => {
  it('关闭态：不解析 Agent、不打开浮窗、不发任何任务请求', async () => {
    setWindowFlag(false);
    const result = await launchAgentTaskEntry({
      scope: 'chapter',
      entry: 'workbench',
      title: '章节续写',
      workId: WORK_ID,
      prefillMessage: '续写'
    });
    expect(result).toEqual({ opened: false, reason: 'disabled' });
    expect(listAgents).not.toHaveBeenCalled();
    expect(getAgentTaskWindowsSnapshot()).toHaveLength(0);
  });

  it('开启态：打开浮窗并预填指令/上下文，优先默认 Agent，不自动创建会话', async () => {
    setWindowFlag(true);
    const result = await launchAgentTaskEntry({
      scope: 'chapter',
      entry: 'workbench',
      title: '章节续写',
      workId: WORK_ID,
      chapterId: CHAPTER_ID,
      context: { chapter_title: '第一章' },
      prefillMessage: '请续写下一段'
    });
    expect(result.opened).toBe(true);
    const windows = getAgentTaskWindowsSnapshot();
    expect(windows).toHaveLength(1);
    expect(windows[0]).toMatchObject({
      sessionId: null,
      scope: 'chapter',
      entry: 'workbench',
      agentId: OTHER_AGENT_ID,
      draftMessage: '请续写下一段',
      context: { chapter_title: '第一章' }
    });
    expect(createAgentTaskSession).not.toHaveBeenCalled();
  });

  it('无启用 Agent 时开启态返回 no_agent，不静默回退旧接口', async () => {
    setWindowFlag(true);
    vi.mocked(listAgents).mockResolvedValue({
      agents: [{ id: AGENT_ID, name: '停用助手', status: 'disabled', is_default: false }] as never
    });
    const result = await launchAgentTaskEntry({
      scope: 'chapter',
      entry: 'workbench',
      title: '章节续写',
      workId: WORK_ID
    });
    expect(result).toMatchObject({ opened: false, reason: 'no_agent' });
    expect(getAgentTaskWindowsSnapshot()).toHaveLength(0);
    expect(createAgentTaskSession).not.toHaveBeenCalled();
  });
});

describe('P3-4 工作台入口互斥 · AgentTaskEntrySwitch', () => {
  it('关闭态：保持旧 AiTaskPanel，不渲染浮窗入口且零会话请求', () => {
    setWindowFlag(false);
    render(<AgentTaskEntrySwitch workId={WORK_ID} chapterId={CHAPTER_ID} />);
    expect(screen.getByText('旧 AI 面板占位')).toBeTruthy();
    expect(screen.queryByRole('button', { name: '打开 Agent 任务浮窗' })).toBeNull();
    expect(listAgents).not.toHaveBeenCalled();
    expect(listAgentTaskSessions).not.toHaveBeenCalled();
    expect(createAgentTaskSession).not.toHaveBeenCalled();
  });

  it('开启态：隐藏旧面板，仅打开一次浮窗且不发起旧 createAiTask/会话请求', async () => {
    setWindowFlag(true);
    const user = userEvent.setup();
    render(<AgentTaskEntrySwitch workId={WORK_ID} chapterId={CHAPTER_ID} />);

    expect(screen.queryByText('旧 AI 面板占位')).toBeNull();
    const input = screen.getByLabelText('补充说明（可选）');
    await user.type(input, '让主角在雨中遇见对手');
    await user.click(screen.getByRole('button', { name: '打开 Agent 任务浮窗' }));

    await waitFor(() => expect(getAgentTaskWindowsSnapshot()).toHaveLength(1));
    expect(listAgents).toHaveBeenCalledTimes(1);
    expect(getAgentTaskWindowsSnapshot()[0]).toMatchObject({
      entry: 'workbench',
      scope: 'chapter',
      draftMessage: '让主角在雨中遇见对手',
      context: expect.objectContaining({ work_id: WORK_ID, chapter_id: CHAPTER_ID })
    });
    expect(createAgentTaskSession).not.toHaveBeenCalled();
    expect(appendAgentTaskMessage).not.toHaveBeenCalled();
  });

  it('关闭开关即可回退：旧面板恢复、不删除服务端会话数据（仅前端不再调用浮窗入口）', async () => {
    setWindowFlag(true);
    const user = userEvent.setup();
    const { unmount } = render(<AgentTaskEntrySwitch workId={WORK_ID} chapterId={CHAPTER_ID} />);
    await user.click(screen.getByRole('button', { name: '打开 Agent 任务浮窗' }));
    await waitFor(() => expect(getAgentTaskWindowsSnapshot()).toHaveLength(1));
    unmount();

    setWindowFlag(false);
    render(<AgentTaskEntrySwitch workId={WORK_ID} chapterId={CHAPTER_ID} />);
    expect(screen.getByText('旧 AI 面板占位')).toBeTruthy();
  });
});

describe('P3-5 任务记录恢复入口 · AgentTaskRecords', () => {
  it('按作品/入口筛选会话，恢复原会话、Agent 与通道，不重新发起首轮', async () => {
    setWindowFlag(true);
    const user = userEvent.setup();
    const session = makeSession();
    const assistant = makeMessage();
    const candidate = makeCandidate();
    vi.mocked(listAgentTaskSessions).mockResolvedValue({ sessions: [session], total: 1, page: 1, page_size: 20 });
    vi.mocked(getAgentTaskSession).mockResolvedValue({
      session,
      messages: [assistant],
      candidates: [candidate]
    });

    render(<AgentTaskRecords workId={WORK_ID} chapterId={CHAPTER_ID} entry="workbench" />);

    expect(await screen.findByText(/章节续写 · 工作台/)).toBeTruthy();
    expect(listAgentTaskSessions).toHaveBeenCalledWith({ work_id: WORK_ID, entry: 'workbench' });

    await user.click(screen.getByRole('button', { name: '恢复会话' }));
    await waitFor(() => expect(getAgentTaskWindowsSnapshot()).toHaveLength(1));
    expect(getAgentTaskWindowsSnapshot()[0]).toMatchObject({
      sessionId: SESSION_ID,
      agentId: AGENT_ID,
      agentName: '默认助手',
      agentLocked: true,
      channel: 'platform',
      channelSource: 'default_platform',
      messages: [assistant],
      candidates: [candidate]
    });
    expect(getAgentTaskSession).toHaveBeenCalledWith(SESSION_ID);
    expect(createAgentTaskSession).not.toHaveBeenCalled();
    expect(appendAgentTaskMessage).not.toHaveBeenCalled();
  });

  it('旧 AI 任务记录仍可读（只读展示，无取消/重试操作）', async () => {
    setWindowFlag(true);
    vi.mocked(listAiTasks).mockResolvedValue({
      tasks: [
        {
          id: '99999999-9999-4999-8999-999999999999',
          work_id: WORK_ID,
          chapter_id: CHAPTER_ID,
          tool: 'continue',
          status: 'succeeded',
          input_summary: {},
          event_seq: 1,
          error: null,
          result_revision_set_id: null,
          created_at: NOW,
          updated_at: NOW
        }
      ],
      total: 1,
      page: 1,
      page_size: 20
    } as never);

    render(<AgentTaskRecords workId={WORK_ID} chapterId={CHAPTER_ID} entry="workbench" />);

    expect(await screen.findByText('旧 AI 任务记录（只读）')).toBeTruthy();
    expect(await screen.findByText('续写')).toBeTruthy();
    expect(screen.queryByRole('button', { name: '取消' })).toBeNull();
    expect(screen.queryByRole('button', { name: '重试' })).toBeNull();
    expect(createAgentTaskSession).not.toHaveBeenCalled();
  });
});
